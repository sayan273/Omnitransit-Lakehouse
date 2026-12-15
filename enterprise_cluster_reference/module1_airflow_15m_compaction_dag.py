"""
REFERENCE SCRIPT (cluster-only) - Module I: 15-minute small-file compaction DAG
Author: Priyanshi Saha

Streaming micro-batches land in Bronze as many small Parquet files. This DAG runs every 15 minutes,
compacts only the *previous closed* partitions (event_date / hour), then VACUUMs expired files.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from airflow import DAG
from airflow.operators.python import PythonOperator, ShortCircuitOperator

DELTA_TABLES = {
    "bronze": "s3a://omnitransit/bronze/telemetry",
    "silver": "s3a://omnitransit/silver/telemetry",
}
ZORDER_COLS = ["lat", "lon"]
MIN_SMALL_FILES = 50          # skip the run when there is nothing worth compacting
TARGET_FILE_MB = 128
VACUUM_HOURS = 168            # 7 days of time travel

default_args = {
    "owner": "priyanshi.saha",
    "retries": 2,
    "retry_delay": timedelta(minutes=2),
    "execution_timeout": timedelta(minutes=12),  # must finish inside the 15-min cadence
}


def _spark():
    from delta import configure_spark_with_delta_pip
    from pyspark.sql import SparkSession

    b = (
        SparkSession.builder.appName("omnitransit-15m-compaction")
        .config("spark.sql.extensions", "io.delta.sql.DeltaSparkSessionExtension")
        .config("spark.sql.catalog.spark_catalog", "org.apache.spark.sql.delta.catalog.DeltaCatalog")
        .config("spark.databricks.delta.optimize.maxFileSize", str(TARGET_FILE_MB * 1024 * 1024))
    )
    return configure_spark_with_delta_pip(b).getOrCreate()


def has_enough_small_files(layer: str, **_) -> bool:
    from delta.tables import DeltaTable

    spark = _spark()
    detail = DeltaTable.forPath(spark, DELTA_TABLES[layer]).detail().first()
    avg_mb = (detail["sizeInBytes"] / max(detail["numFiles"], 1)) / 1e6
    return detail["numFiles"] >= MIN_SMALL_FILES and avg_mb < TARGET_FILE_MB / 4


def optimize(layer: str, data_interval_start: str, data_interval_end: str, **_):
    spark = _spark()
    path = DELTA_TABLES[layer]
    where = f"ts >= '{data_interval_start}' AND ts < '{data_interval_end}'"
    spark.sql(f"OPTIMIZE delta.`{path}` WHERE {where} ZORDER BY ({', '.join(ZORDER_COLS)})")


def vacuum(layer: str, **_):
    spark = _spark()
    spark.sql(f"VACUUM delta.`{DELTA_TABLES[layer]}` RETAIN {VACUUM_HOURS} HOURS")


with DAG(
    dag_id="omnitransit_15m_compaction",
    description="15-minute OPTIMIZE + Z-Order of Bronze/Silver Delta tables",
    start_date=datetime(2026, 1, 1),
    schedule="*/15 * * * *",
    catchup=False,
    max_active_runs=1,          # never overlap two compactions on the same table
    default_args=default_args,
    tags=["omnitransit", "module1", "delta"],
) as dag:
    for layer in DELTA_TABLES:
        gate = ShortCircuitOperator(task_id=f"{layer}_needs_compaction", python_callable=has_enough_small_files, op_kwargs={"layer": layer})
        opt = PythonOperator(
            task_id=f"{layer}_optimize_zorder",
            python_callable=optimize,
            op_kwargs={
                "layer": layer,
                "data_interval_start": "{{ data_interval_start.to_datetime_string() }}",
                "data_interval_end": "{{ data_interval_end.to_datetime_string() }}",
            },
        )
        vac = PythonOperator(task_id=f"{layer}_vacuum", python_callable=vacuum, op_kwargs={"layer": layer}, trigger_rule="all_done")
        gate >> opt >> vac
