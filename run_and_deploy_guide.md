# OmniTransit Lakehouse — Run & Deploy Guide

> [!NOTE]
> Whenever you update your Groq API key in `console.groq.com`, make sure to update it in **all three places** if you use all modes: [backend/.env](file:///c:/Users/Sayan/OneDrive/Desktop/omnitransit-lakehouse/omnitransit-lakehouse/backend/.env) (local uvicorn), [.env](file:///c:/Users/Sayan/OneDrive/Desktop/omnitransit-lakehouse/omnitransit-lakehouse/.env) (Docker Compose), and Modal Secrets (`omnitransit-secrets`).

---

## 1. Run Locally (Without Docker — Fastest)

You do **not** need Docker Desktop running for this mode. Open **two PowerShell terminals**:

### Terminal 1 — Backend (FastAPI + YOLOv8s + DPR + Groq)
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --port 7860 --env-file .env
```

### Terminal 2 — Frontend (Next.js)
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\frontend
npm run dev
```

* **App UI:** http://localhost:3000
* **API Health:** http://localhost:7860/health (confirm `"llm": "groq:qwen/qwen3.8-27b"`)
* **API Docs:** http://localhost:7860/docs
* **To stop:** Press `Ctrl + C` in both terminals.

### Environment File ([backend/.env](file:///c:/Users/Sayan/OneDrive/Desktop/omnitransit-lakehouse/omnitransit-lakehouse/backend/.env))
```env
USE_YOLO=1
USE_DPR=1
QDRANT_URL=
QDRANT_API_KEY=
GROQ_API_KEY=<YOUR_ACTIVE_GROQ_KEY>
GROQ_MODEL=qwen/qwen3.8-27b
```

---

## 2. Run Locally (Full Docker Stack — MinIO + Qdrant + Backend + Frontend)

Use this when you want real S3 object storage (**MinIO**) and a persistent **Qdrant** HNSW server locally.

1. Open **Docker Desktop** from the Windows Start Menu and wait until the bottom-left says **Engine running**.
2. Ensure root [.env](file:///c:/Users/Sayan/OneDrive/Desktop/omnitransit-lakehouse/omnitransit-lakehouse/.env) has your active `GROQ_API_KEY` and `GROQ_MODEL=qwen/qwen3.8-27b`.
3. Start the containers:
   ```powershell
   cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse
   docker compose up -d
   ```
   *(If you ever edit code in `backend/` or `frontend/`, rebuild with `docker compose up --build -d`.)*

* **App UI:** http://localhost:3000
* **Backend Docs:** http://localhost:7860/docs
* **MinIO Console:** http://localhost:9001 (`minioadmin` / `minioadmin`)
* **Qdrant:** http://localhost:6333
* **To stop & free RAM:**
  ```powershell
  docker compose down
  ```
  *(You can then quit Docker Desktop from the system tray.)*

---

## 3. Public Cloud Deployment (Modal Backend + Vercel Frontend)

Your cloud app runs completely online — Docker Desktop and your PC do **not** need to stay on.

### A. Backend on Modal (`backend/modal_app.py`)
* **Live URL:** `https://sayanbose296--omnitransit-lakehouse-web.us-east.modal.run`
* **Health Check:** https://sayanbose296--omnitransit-lakehouse-web.us-east.modal.run/health

#### First-time / Re-auth (only needed if switching accounts)
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\modal.exe token new
```

#### Create or Update the Groq Secret
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\modal.exe secret create --force omnitransit-secrets GROQ_API_KEY=<YOUR_ACTIVE_GROQ_KEY> GROQ_MODEL=qwen/qwen3.8-27b
```

#### Deploy / Wake Up Backend
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\modal.exe deploy modal_app.py
```

#### Stop Backend Between Demos (Saves 100% of Free Credits)
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\modal.exe app stop omnitransit-lakehouse
```

> [!TIP]
> **Preventing idle credit drain:** Even when `omnitransit-lakehouse` is deployed, leaving a browser tab open on the **Command Center** (`/`) holds the `/ws/live` WebSocket open, which keeps Modal's container awake. Close the tab when finished, or run `modal.exe app stop omnitransit-lakehouse` until your next demo.

---

### B. Frontend on Vercel (`frontend/`)
* **GitHub Repo:** `sayan273/Omnitransit-Lakehouse`
* **Vercel Settings** (at [vercel.com/new](https://vercel.com/new)):
  * **Framework Preset:** `Next.js`
  * **Root Directory:** `frontend`
  * **Environment Variable:**
    * `NEXT_PUBLIC_API_URL` = `https://sayanbose296--omnitransit-lakehouse-web.us-east.modal.run` *(no trailing slash)*

#### Pushing Code Updates to GitHub (Triggers Vercel Auto-Redeploy)
```powershell
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse
git status
git add .
git commit -m "Describe your update"
git push
```

---

## 4. Verification Checks (Optional)

Run these one-shot checks before committing changes:
```powershell
# Backend API tests (uses a temporary lake, leaves nothing running)
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\backend
.\.venv\Scripts\python.exe tests\test_api.py

# Frontend TypeScript & production build check
cd C:\Users\Sayan\OneDrive\Desktop\omnitransit-lakehouse\omnitransit-lakehouse\frontend
npm run build
```
