"""
REFERENCE SCRIPT (cluster-only) - Module I: PySpark + Arrow + Delta Z-Order
Author: Priyanshi Saha

Runs on a Spark 3.5 / Delta 3.x cluster (not imported by the demo backend; the backend's
`app/module1_lakehouse/` re-implements the same logic with PyArrow + delta-rs on one node).

Pipeline:  Bronze (raw telemetry, many small files)
        -> Silver (Arrow-vectorised features: Haversine speed, bbox area / occupancy)
        -> Gold   (corridor x hour aggregates)
        -> OPTIMIZE ... ZORDER BY (lat, lon)
"""
from __future__ import annotations

import pyarrow as pa
import pyarrow.compute as pc
from pyspark.sql import SparkSession, functions as F, types as T

BRONZE = "s3a://omnitransit/bronze/telemetry"
SILVER = "s3a://omnitransit/silver/telemetry"
GOLD = "s3a://omnitransit/gold/corridor_hourly"
SPEEDING_KMH = 105.0
R_KM = 6371.0088

spark = (
    SparkSession.builder.appName("omnitransit-module1-arrow-zorder")
    .config("spark.sql.extensions", "io.delta.sql.DeltaSparkSessionExtension")
    .config("spark.sql.catalog.spark_catalog", "org.apache.spark.sql.delta.catalog.DeltaCatalog")
    # Arrow-backed columnar transfer & vectorised UDF execution
    .config("spark.sql.execution.arrow.pyspark.enabled", "true")
    .config("spark.sql.execution.arrow.maxRecordsPerBatch", "65536")
    .config("spark.databricks.delta.optimizeWrite.enabled", "true")
    .config("spark.databricks.delta.autoCompact.enabled", "true")
    .getOrCreate()
)

SILVER_SCHEMA = T.StructType(
    [
        T.StructField("event_id", T.StringType()),
        T.StructField("vehicle_id", T.StringType()),
        T.StructField("ts", T.TimestampType()),
        T.StructField("lat", T.DoubleType()),
        T.StructField("lon", T.DoubleType()),
        T.StructField("corridor", T.StringType()),
        T.StructField("dist_km", T.DoubleType()),
        T.StructField("speed_kmh_derived", T.DoubleType()),
    ]
)


def haversine_speed(batches):
    """mapInArrow kernel: each Arrow RecordBatch is one vehicle-sorted partition slice.
    Entirely columnar - no per-row Python."""
    for batch in batches:
        t = pa.Table.from_batches([batch])
        lat, lon, ts = t["lat"], t["lon"], t["ts"]
        plat = pa.concat_arrays([pa.nulls(1, pa.float64()), lat.combine_chunks().slice(0, len(lat) - 1)])
        plon = pa.concat_arrays([pa.nulls(1, pa.float64()), lon.combine_chunks().slice(0, len(lon) - 1)])
        pts = pa.concat_arrays([pa.nulls(1, ts.type), ts.combine_chunks().slice(0, len(ts) - 1)])
        rad = lambda a: pc.multiply(a, 3.141592653589793 / 180.0)
        dlat, dlon = rad(pc.subtract(lat.combine_chunks(), plat)), rad(pc.subtract(lon.combine_chunks(), plon))
        s1, s2 = pc.sin(pc.divide(dlat, 2.0)), pc.sin(pc.divide(dlon, 2.0))
        a = pc.add(pc.multiply(s1, s1), pc.multiply(pc.multiply(pc.cos(rad(plat)), pc.cos(rad(lat.combine_chunks()))), pc.multiply(s2, s2)))
        dist = pc.multiply(pc.asin(pc.sqrt(a)), 2 * R_KM)
        dt_h = pc.divide(pc.cast(pc.subtract(ts.combine_chunks(), pts), pa.int64()).cast(pa.float64()), 3.6e9)
        speed = pc.divide(dist, dt_h)
        out = t.append_column("dist_km", dist).append_column("speed_kmh_derived", speed)
        yield from out.select(SILVER_SCHEMA.fieldNames()).to_batches()


def build_silver():
    bronze = spark.read.format("delta").load(BRONZE)
    clean = (
        bronze.filter(F.col("lat").between(-90, 90) & F.col("lon").between(-180, 180))
        .dropDuplicates(["event_id"])
        .repartition("vehicle_id")
        .sortWithinPartitions("vehicle_id", "ts")
    )
    silver = clean.mapInArrow(haversine_speed, SILVER_SCHEMA).filter(
        F.col("speed_kmh_derived").isNotNull() & (F.col("speed_kmh_derived") <= 200)
    )
    silver = silver.withColumn("is_speeding", F.col("speed_kmh_derived") > SPEEDING_KMH).withColumn(
        "ts_hour", F.date_trunc("hour", "ts")
    )
    silver.write.format("delta").mode("overwrite").save(SILVER)


def build_gold():
    (
        spark.read.format("delta").load(SILVER)
        .groupBy("corridor", "ts_hour")
        .agg(
            F.count("*").alias("events"),
            F.avg("speed_kmh_derived").alias("avg_speed_kmh"),
            F.max("speed_kmh_derived").alias("max_speed_kmh"),
            F.sum(F.col("is_speeding").cast("int")).alias("speeding_events"),
            F.countDistinct("vehicle_id").alias("active_vehicles"),
        )
        .write.format("delta").mode("overwrite").save(GOLD)
    )


def zorder_optimize():
    """Bin-pack small files and co-locate by (lat, lon) so bbox queries skip most files."""
    spark.sql(f"OPTIMIZE delta.`{SILVER}` ZORDER BY (lat, lon)")
    spark.sql(f"OPTIMIZE delta.`{BRONZE}` ZORDER BY (lat, lon)")


if __name__ == "__main__":
    build_silver()
    build_gold()
    zorder_optimize()
    spark.stop()
