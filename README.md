# BookInn — Hotel Management System

BookInn is a full-stack MERN (MongoDB, Express, React, Node.js) hotel management application featuring room browsing, reservations, JWT authentication, GridFS image storage, and Razorpay payment processing.

---

## ☁️ Production Deployment (AWS Serverless + GitHub Actions CI/CD)

BookInn is deployed on AWS (`ap-south-1`) with **S3 + CloudFront (OAC)** for the React frontend, **AWS Lambda (Node.js 22) + Function URL (`live` alias)** for the Express API, **MongoDB Atlas** (with GridFS images), and automated **GitHub Actions CI/CD** using OIDC and manual `production` approvals.

- See **[`DEPLOYMENT.md`](DEPLOYMENT.md)** for full architecture details, deployment steps, rollback instructions, CloudWatch/Actions log reading, and teardown commands.

---

## Architecture

### Runtime Architecture

```mermaid
flowchart LR
  User["Browser - React and Vite"] -->|"HTTPS static app and SPA routes"| CF["Amazon CloudFront"]
  CF -->|"Origin Access Control OAC"| S3["Private S3 Bucket"]
  User -->|"HTTPS API with JWT and CORS"| FURL["Lambda Function URL - live alias"]
  FURL --> API["AWS Lambda - bookinn-api Express Node 22"]
  API -->|"Rooms, Users, Bookings, and GridFS images"| Atlas["MongoDB Atlas"]
  API -->|"Daily user and global chat limits"| Quota["MongoDB ChatUsage Collection"]
  API -->|"Converse API - Amazon Nova Lite"| Bedrock["Amazon Bedrock - ap-south-1"]
  API -->|"4 Chat Tools - search, bookings, book draft, cancel draft"| ChatUI["Draft Cards Only - never books or cancels"]
  ChatUI -->|"User clicks Confirm or Confirm Cancellation"| API
  User -->|"Razorpay Checkout Test Mode"| RzpUI["Razorpay Checkout"]
  API -->|"Server orders and refunds"| RzpAPI["Razorpay API"]
```

### CI/CD Pipeline

```mermaid
flowchart LR
  PR["Pull Request to main"] --> CI1["CI Workflow - npm test, Vite build, Lambda zip"]
  CI1 -->|"Approved and merged"| Main["Push to main"]
  Main --> CI2["CI Workflow - tests, build, upload artifacts"]
  CI2 -->|"workflow_run success"| Gate["Manual Approval - production environment"]
  Gate --> OIDC["GitHub OIDC IAM Role - no stored AWS keys"]
  OIDC --> Deploy["Deploy Lambda version and live alias"]
  Deploy --> S3Sync["Archive Release, S3 Sync, CloudFront Invalidation"]
  S3Sync --> Smoke["Live API, CORS, and CloudFront Smoke Tests"]
  Manual["Manual Rollback Dispatch - lambda_version"] --> GateRB["Manual Approval - production environment"]
  GateRB --> OIDCRB["GitHub OIDC IAM Role"]
  OIDCRB --> Restore["Restore live alias and matching Release to S3 + CloudFront"]
  Restore --> SmokeRB["Live Smoke Tests"]
```

### Booking and Payment Sequence

```mermaid
sequenceDiagram
  participant User as "Browser"
  participant Chat as "Chat API and Bedrock"
  participant API as "Express Lambda API"
  participant DB as "MongoDB Atlas"
  participant RZP as "Razorpay"

  User->>API: Search rooms by dates, guests, and budget
  API->>DB: Query rooms and active 15-minute holds
  DB-->>API: Available room types and prices
  API-->>User: Show available rooms

  opt Chat booking path
    User->>Chat: Ask assistant to book a room
    Chat->>DB: Check availability and compute server price
    Chat-->>User: Show Booking Draft card - nothing booked
    User->>API: Click Confirm on draft card
  end

  User->>API: Create booking
  API->>DB: Check availability and max 2 unpaid holds
  DB-->>API: Save pending booking with 15-minute hold
  User->>API: Create Razorpay order
  API->>RZP: Create order with server-calculated INR amount
  RZP-->>API: Return Order ID
  API-->>User: Return Order ID for Checkout
  User->>RZP: Complete payment in Test Mode
  RZP-->>User: Return Payment ID and HMAC signature
  User->>API: Verify payment signature
  API->>API: Validate booking ownership, Order ID, and HMAC SHA256

  alt Hold valid or room still available
    API->>DB: Mark booking paid and confirmed
    API-->>User: Booking confirmed
  else Already cancelled or expired hold taken
    API->>RZP: Request automatic full refund
    RZP-->>API: Refund ID and refund status
    API->>DB: Save cancelled status and refund state
    API-->>User: Return 409 with auto-refund result or failed status
  end

  opt Customer cancellation before check-in
    opt Chat cancellation path
      User->>Chat: Ask assistant to cancel booking
      Chat->>DB: Load active bookings only with short refs
      Chat-->>User: Show Cancellation Draft card - nothing cancelled
      User->>API: Click Confirm Cancellation
    end
    User->>API: Cancel booking
    API->>DB: Check owner and IST check-in cut-off
    alt Paid booking cancelled before check-in
      API->>RZP: Issue full refund
      RZP-->>API: Pending, processing, processed, or failed status
    end
    API->>DB: Save cancelled status and refund tracking
    API-->>User: Return cancellation and refund result
  end
```

### Security, Limits, and Known Limitations

- **Security:**
  - **Authentication & roles:** JWT Bearer authentication (`protect` and `adminOnly` middleware); public signup always assigns the `user` role and ignores any client-supplied role.
  - **Server-side integrity:** Room booking prices, Razorpay order amounts, and HMAC SHA256 payment verification are always computed on the server (`createOrder` and `verifyPayment`), with ownership checks on all booking, payment, and chat endpoints.
  - **Chatbot isolation:** `POST /api/chat` reads `userId` strictly from the verified JWT, strips client-supplied `toolUse`/`toolResult`/system blocks from chat history, rejects raw database IDs from the model, omits cancelled bookings from chat tools, and never confirms bookings or cancellations without an explicit UI button click.
  - **IAM & CI/CD:** GitHub Actions authenticates to AWS via short-lived **OIDC** tokens (`environment: production`), Lambda uses `bookinn-lambda-role` scoped only to the Amazon Nova Lite inference profile and APAC foundation models, and no AWS access keys are stored in git or GitHub Secrets.
- **Limits:**
  - **Uploads:** Admin room photo uploads allow up to **10 files** and **4 MB total** per request (safely below AWS Lambda's 6 MB payload ceiling), stored in MongoDB **GridFS**.
  - **Booking holds:** Unpaid `pending` bookings hold a room for **15 minutes**, capped at **2 active unpaid holds per user**.
  - **Chat usage & input caps:** Daily limits stored in MongoDB (`ChatUsage`, partitioned in `Asia/Kolkata` with 7-day TTL) default to **10 messages/user/day** and **50 messages/app/day** (`CHAT_USER_DAILY_LIMIT` / `CHAT_GLOBAL_DAILY_LIMIT`), with max **500 characters** per message, **8 history messages**, **512 output tokens**, and **3 tool rounds**.
- **Known Limitations:**
  - **No Razorpay webhook yet:** Payment verification relies on the browser calling `POST /api/payments/verify` after Checkout completes; if the browser closes early, a captured payment can be missed.
  - **Cancellation & refund boundaries:** Customers cannot cancel paid bookings on or after the check-in date (`Asia/Kolkata`); chat does not support custom/partial refunds, refund retries, or admin actions; failed automatic refunds are marked `Refund Failed` for manual follow-up.

---

## 🚀 Legacy Automated Deployment on Fresh AWS EC2

This repository includes a fully automated, idempotent production deployment script ([`deploy.sh`](deploy.sh)) tailored for a fresh **Ubuntu 22.04 LTS** EC2 instance.

### 1. EC2 Instance Requirements
- **Operating System:** Ubuntu 22.04 LTS (Jammy Jellyfish)
- **Instance Type:** `t3.small` / `t2.medium` (Minimum 1 GB RAM, 2 GB+ recommended for React build)
- **Security Group Inbound Rules:**
  - **HTTP (Port 80):** `0.0.0.0/0` (Public web access)
  - **HTTPS (Port 443):** `0.0.0.0/0` (SSL/TLS access)
  - **SSH (Port 22):** Your IP (For terminal administration)
  - *Note: Backend (port 5000) and MongoDB (port 27017) are internal and do not need to be opened.*

---

### 2. Deployment Methods

#### Method A: 1-Click Zero-SSH Launch (via AWS EC2 User Data)
When launching an EC2 instance in the AWS Console, paste the following into the **User Data** field under **Advanced Details**:

```bash
#!/bin/bash
set -e

# Target application directory
APP_DIR="/home/ubuntu/apps/BookInn"
REPO_URL="https://github.com/umer241419it-hue/BookInn.git"

# Optional deployment variables (Fill in with your actual keys if available)
export RAZORPAY_KEY_ID=""
export RAZORPAY_KEY_SECRET=""
export JWT_SECRET=""

# Create application directory
mkdir -p /home/ubuntu/apps
chown -R ubuntu:ubuntu /home/ubuntu/apps

# Install Git
apt-get update -y
apt-get install -y git

# Clone or pull repository
if [ ! -d "$APP_DIR/.git" ]; then
    sudo -u ubuntu git clone "$REPO_URL" "$APP_DIR"
else
    cd "$APP_DIR"
    sudo -u ubuntu git pull origin main
fi

# Run complete automated deployment
cd "$APP_DIR"
chmod +x deploy.sh

./deploy.sh

exit 0
```

#### Method B: Manual SSH Deployment
Connect to your EC2 instance via SSH and run:

```bash
mkdir -p /home/ubuntu/apps
cd /home/ubuntu/apps
git clone https://github.com/umer241419it-hue/BookInn.git
cd BookInn
chmod +x deploy.sh
sudo ./deploy.sh
```

To provide environment variables during manual deployment:
```bash
sudo RAZORPAY_KEY_ID="rzp_test_xxxx" RAZORPAY_KEY_SECRET="yyyy" ./deploy.sh
```

---

## ⚙️ How the Deployment Works

[`deploy.sh`](deploy.sh) executes the following tasks non-interactively:

1. **Root Verification & User Detection:** Validates root permissions while detecting the unprivileged EC2 user (`ubuntu`) for PM2 process ownership and file security.
2. **System Dependencies:**
   - Installs `git`, `curl`, `nginx`, `gnupg`, `ca-certificates`, and `build-essential`.
   - Installs **Node.js 22.x** and `npm` via the official NodeSource repository.
   - Installs **MongoDB 8.0 Community Edition** & Database Tools (`mongoimport`).
   - Installs **PM2** globally.
3. **Database Initialization:**
   - Enables and starts `mongod`.
   - Imports seed JSON data if present in migration folders (supporting both JSON array and NDJSON formats).
4. **Backend Setup:**
   - Installs backend dependencies in `hotel-backend`.
   - Generates a secure cryptographic `JWT_SECRET` (if none supplied) and populates `hotel-backend/.env`.
   - Starts Express with **PM2** under `bookinn-backend` and configures systemd reboot persistence (`pm2 startup`).
5. **Frontend Setup & Build:**
   - Dynamically determines the EC2 public IP via AWS IMDSv2 metadata.
   - Configures `hotel-frontend/.env` with `VITE_API_URL=http://<EC2_PUBLIC_IP>/api` (or `/api`).
   - Installs dependencies and runs `npm run build`.
6. **Nginx Reverse Proxy & Permissions:**
   - Serves React SPA from `hotel-frontend/dist` with `try_files $uri $uri/ /index.html;`.
   - Proxies `/api/` to `http://127.0.0.1:5000/api/`.
   - Applies `755` permissions across parent folders so Nginx (`www-data`) avoids 403 Forbidden errors.
7. **Strict Health Checks:**
   - Validates `mongod`, `nginx`, PM2 process state, and HTTP endpoints (`http://127.0.0.1/api/rooms`, `http://127.0.0.1/`).
   - Fails immediately with diagnostic logs if critical components are non-responsive.

---

## 🔑 Environment Variables

### Backend Configuration (`hotel-backend/.env`)
Template provided in [`hotel-backend/.env.example`](hotel-backend/.env.example) and [`.env.example`](.env.example):

| Variable | Description | Default / Fallback |
| :--- | :--- | :--- |
| `PORT` | Port Express listens on | `5000` |
| `MONGO_URI` | MongoDB connection string | `mongodb://localhost:27017/bookinn` |
| `JWT_SECRET` | Secret key for JWT auth | *Auto-generated 32-byte hex* |
| `RAZORPAY_KEY_ID` | Razorpay Key ID | *Optional / configurable* |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret | *Optional / configurable* |

### Frontend Configuration (`hotel-frontend/.env`)
Template provided in [`hotel-frontend/.env.example`](hotel-frontend/.env.example):

| Variable | Description | Default / Production Value |
| :--- | :--- | :--- |
| `VITE_API_URL` | Base API endpoint | `http://<EC2_PUBLIC_IP>/api` or `/api` |
| `VITE_RAZORPAY_KEY_ID` | Razorpay Key ID for client modal | *Optional / matches backend* |

---

## 🔄 How to Redeploy / Update

`deploy.sh` is completely **idempotent**. Running it again updates and rebuilds without duplicating processes or wiping configuration:

```bash
cd /home/ubuntu/apps/BookInn
git pull origin main
sudo ./deploy.sh
```

---

## 🔍 Monitoring and Logs

### PM2 Backend Logs
```bash
# View live backend logs
pm2 logs bookinn-backend

# View process status
pm2 status

# Restart backend process
pm2 restart bookinn-backend
```

### Nginx Logs
```bash
# Live error log
sudo tail -f /var/log/nginx/error.log

# Live access log
sudo tail -f /var/log/nginx/access.log

# Test configuration syntax
sudo nginx -t
```

### MongoDB Service
```bash
# Service status
sudo systemctl status mongod

# Service logs
sudo journalctl -u mongod -n 50 --no-pager
```

---

## 🗄️ MongoDB Seed Data Import

If you have exported JSON seed data:

```bash
# JSON array format (e.g., [ {...}, {...} ])
mongoimport --db bookinn --collection rooms --file BookInn-Migration/bookinn.rooms.json --jsonArray --mode=upsert
mongoimport --db bookinn --collection bookings --file BookInn-Migration/bookinn.bookings.json --jsonArray --mode=upsert

# Newline-delimited JSON format (NDJSON)
mongoimport --db bookinn --collection rooms --file rooms.ndjson --mode=upsert
```
