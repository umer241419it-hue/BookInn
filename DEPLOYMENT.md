# BookInn — AWS Serverless Deployment & CI/CD Guide

BookInn runs on a near-zero-cost serverless architecture in **`ap-south-1`** (Mumbai) with automated GitHub Actions CI/CD and no long-lived AWS keys.

---

## 1. Architecture

```mermaid
flowchart LR
    U["Browser"] -->|"HTTPS"| CF["CloudFront\n(E1ANTQQOJW6YYD)"]
    CF -->|"OAC (Private)"| S3["S3 Bucket\n(bookinn-frontend-982614288546-ap-south-1)"]
    U -->|"HTTPS /api/* + CORS"| FURL["Lambda Function URL\n(alias: live)"]
    FURL --> LAMBDA["AWS Lambda\n(bookinn-api, Node.js 22)"]
    LAMBDA -->|"Mongoose + GridFS"| ATLAS["MongoDB Atlas (Free M0)"]
    LAMBDA -->|"Test Mode"| RZP["Razorpay API"]
    LAMBDA -->|"Converse API (Nova Lite)"| BEDROCK["Amazon Bedrock (ap-south-1)"]
```

### Live AWS Resources (`ap-south-1`)
| Component | Identifier / Value | Notes |
|---|---|---|
| **Frontend URL** | `https://d3vr3g3neb5vsa.cloudfront.net` | CloudFront Distribution `E1ANTQQOJW6YYD`, default root `index.html`, `403`/`404` → `/index.html` (`200`), WAF disabled |
| **Private S3 Bucket** | `bookinn-frontend-982614288546-ap-south-1` | Block all public access ON; readable only via CloudFront OAC `E71RDSVODGSFC` |
| **Backend Lambda** | `bookinn-api` | `nodejs22.x`, handler `lambda.handler`, `512 MB`, `30 s` timeout, total upload limit `< 4 MB` |
| **Lambda `live` Function URL** | `https://4j23iirwkit6fjxrijetffvy5m0rznkj.lambda-url.ap-south-1.on.aws/` | Attached to alias `live`, Auth `NONE`, Function URL CORS **OFF** (Express handles CORS via `CLIENT_URL`) |
| **GitHub OIDC Role** | `arn:aws:iam::982614288546:role/bookinn-github-actions-deploy` | Scoped strictly to `umer241419it-hue/BookInn` `production` environment |
| **Budget Alert** | AWS Budgets (`$0.50` / `$1` threshold) | Configured in AWS Billing Console |

### Lambda Runtime Environment Variables (AWS Console Only — Never in Git)
Configured on **AWS Lambda → `bookinn-api` → Configuration → Environment variables**:
- `NODE_ENV=production`
- `MONGO_URI` *(MongoDB Atlas connection string)*
- `JWT_SECRET`
- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`
- `CLIENT_URL=https://d3vr3g3neb5vsa.cloudfront.net` *(comma-separated if multiple origins are needed)*
- `BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0`
- `BEDROCK_REGION=ap-south-1`
- `CHAT_USER_DAILY_LIMIT=10`
- `CHAT_GLOBAL_DAILY_LIMIT=50`

### Lambda IAM Permissions for Bedrock (`bookinn-lambda-role`)
`bookinn-lambda-role` has an inline policy allowing `bedrock:InvokeModel` strictly on `arn:aws:bedrock:ap-south-1:982614288546:inference-profile/apac.amazon.nova-lite-v1:0` and its 6 underlying APAC `amazon.nova-lite-v1:0` foundation model ARNs (`ap-south-1`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ap-northeast-2`, `ap-northeast-3`). No IAM access keys are stored.

---

## 2. How the GitHub Actions CI/CD Pipeline Works

Three workflows live under [`.github/workflows/`](.github/workflows/):

1. **[`ci.yml`](.github/workflows/ci.yml) (`CI`):**
   - Triggers on every **pull request** targeting `main` and every **push** to `main`.
   - Installs dependencies, runs backend tests (`npm test` — no real DB or Razorpay account required), builds `hotel-frontend` (`npm run build`), packages `bookinn-backend.zip` with production dependencies only (no `.env`, no tests), and uploads `frontend-dist` and `backend-lambda-zip` artifacts.
2. **[`deploy.yml`](.github/workflows/deploy.yml) (`Deploy to AWS`):**
   - Triggers automatically **only after `CI` succeeds on a push to `main`** (`workflow_run`).
   - Enforces single-deploy concurrency (`production-deploy`) and waits for manual reviewer approval in the GitHub **`production`** environment.
   - Logs into AWS using **OIDC** (no stored AWS access keys), downloads the exact CI artifacts, updates `bookinn-api`, publishes a new numbered Lambda version, updates the **`live`** alias, archives the matching frontend build as a GitHub Release (`release-v<N>`), syncs to S3, invalidates CloudFront (`/*`), and runs live API + CloudFront smoke tests.
3. **[`rollback.yml`](.github/workflows/rollback.yml) (`Rollback Production`):**
   - Manual `workflow_dispatch` workflow gated by the **`production`** environment approval.
   - Takes `lambda_version` (e.g., `2`), verifies the version exists, downloads the matching `release-v<N>` frontend archive from GitHub Releases, points Lambda `live` back to that version, restores S3, invalidates CloudFront, and runs smoke tests.

### GitHub Settings Required
- **Repository Variables** (*Settings → Secrets and variables → Actions → Variables*):
  - `AWS_REGION` = `ap-south-1`
  - `AWS_DEPLOY_ROLE_ARN` = `arn:aws:iam::982614288546:role/bookinn-github-actions-deploy`
  - `LAMBDA_FUNCTION_NAME` = `bookinn-api`
  - `S3_BUCKET` = `bookinn-frontend-982614288546-ap-south-1`
  - `CLOUDFRONT_DIST_ID` = `E1ANTQQOJW6YYD`
  - `CLOUDFRONT_DOMAIN` = `d3vr3g3neb5vsa.cloudfront.net`
  - `VITE_API_URL` = `https://4j23iirwkit6fjxrijetffvy5m0rznkj.lambda-url.ap-south-1.on.aws/api`
  - `VITE_RAZORPAY_KEY_ID` = *(your Razorpay test key ID)*
- **Branch Protection on `main`**: Requires a pull request and passing `Build & Test` check before merging.

---

## 3. How to Deploy Changes

1. Create a feature branch and push your changes:
   ```bash
   git checkout -b feat/my-change
   git add <files>
   git commit -m "feat: describe change"
   git push -u origin feat/my-change
   ```
2. Open a Pull Request into `main` on GitHub and wait for **`CI` (`Build & Test`)** to turn green.
3. Merge the Pull Request into `main`.
4. Go to **GitHub → Actions → `Deploy to AWS`**, click the waiting run → **Review deployments** → check **`production`** → click **Approve and deploy**.
5. Confirm all steps pass, including **Smoke test live API and CloudFront site**.

---

## 4. How to Roll Back

1. Find the previous working version under **GitHub → Releases** (for example, `release-v2` corresponds to Lambda version `2`).
2. Go to **GitHub → Actions → `Rollback Production`** → click **Run workflow**.
3. Enter `2` in **Lambda version number to restore** and click **Run workflow**.
4. Click into the run → **Review deployments** → check **`production`** → **Approve and deploy**.
5. Wait for **Smoke test restored API and CloudFront site** to pass.

---

## 5. How to Read Failed Logs

### GitHub Actions Logs
- **In Browser:** Open the failed workflow run in **GitHub → Actions**, click the red step (e.g., `Run backend tests`, `Configure AWS credentials via OIDC`, or `Smoke test`), and expand the error lines.
- **Via GitHub CLI:**
  ```powershell
  gh run list --limit 5
  gh run view <RUN_ID> --log-failed
  ```

### AWS Lambda Runtime Logs (CloudWatch)
- **In AWS Console:** Open **Lambda (`ap-south-1`) → `bookinn-api` → Monitor → View CloudWatch logs** → click the newest log stream.
- **Via AWS CLI:**
  ```powershell
  aws logs tail /aws/lambda/bookinn-api --region ap-south-1 --since 30m --follow
  ```

### Common Issues & Fixes
- **`Could not assume role with OIDC`:** Confirm the job runs in `environment: production` and the IAM role trust policy matches `repo:umer241419it-hue/BookInn:environment:production` (or the `@<owner_id>/<repo_id>` format shown in CloudTrail `AssumeRoleWithWebIdentity` events in `ap-south-1`).
- **`CORS` blocked in browser:** Verify Lambda's `CLIENT_URL` matches `https://d3vr3g3neb5vsa.cloudfront.net` (no trailing slash) and Function URL CORS remains **OFF** in AWS Console.
- **Image upload fails with `400` or `413`:** Total combined upload size must be under **4 MB** (AWS Lambda request payload limit is 6 MB).
- **MongoDB connection timeout in Lambda:** Check MongoDB Atlas **Network Access** includes `0.0.0.0/0` (`Active`).
- **Chatbot shows "temporarily unavailable":** Verify `BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0` and `BEDROCK_REGION=ap-south-1` are set on `bookinn-api`, and `bookinn-lambda-role` allows `bedrock:InvokeModel` on the inference profile and underlying APAC models.

---

## 6. Known Limitations
- **No Razorpay webhook yet:** Payment verification currently relies on the browser calling `POST /api/payments/verify` after Razorpay Checkout completes, so a captured payment can be missed if the browser closes or loses connectivity before calling `verifyPayment`.
- **Chat booking & cancellation rules:**
  - Unpaid pending bookings expire after 15 minutes (max 2 unpaid holds per user). Paid bookings cannot be cancelled by customers on or after the check-in date (`Asia/Kolkata`).
  - Chat uses `prepare_booking_draft` and `prepare_cancellation_draft` (read-only); booking/cancellation only runs after the user clicks **Confirm** / **Confirm Cancellation** in the UI (`Confirm Cancellation` maps server-assigned short references `1, 2, 3...` to the user's own bookings and calls `DELETE /api/bookings/:id`). Custom refunds, refund retries, and admin actions are not supported in chat.
  - Chat usage is capped in MongoDB via `CHAT_USER_DAILY_LIMIT` (default `10`) and `CHAT_GLOBAL_DAILY_LIMIT` (default `50`) per day (`Asia/Kolkata`).

---

## 7. How to Shut Everything Down to Avoid Charges

If you ever want to tear down **only** BookInn's AWS resources (without touching any other projects in your AWS account):

```powershell
# 1. Delete CloudFront distribution (must disable first via Console or get ETag, then delete)
#    In AWS Console: CloudFront -> E1ANTQQOJW6YYD -> Disable -> wait for Deployed -> Delete
#    Also delete OAC E71RDSVODGSFC under CloudFront -> Origin access

# 2. Empty and delete the BookInn S3 bucket
aws s3 rm s3://bookinn-frontend-982614288546-ap-south-1 --recursive
aws s3api delete-bucket --bucket bookinn-frontend-982614288546-ap-south-1 --region ap-south-1

# 3. Delete Lambda Function URL, alias, and function
aws lambda delete-function-url-config --region ap-south-1 --function-name bookinn-api --qualifier live
aws lambda delete-alias --region ap-south-1 --function-name bookinn-api --name live
aws lambda delete-function --region ap-south-1 --function-name bookinn-api

# 4. Delete BookInn IAM role & CloudWatch log group
aws iam delete-role-policy --role-name bookinn-github-actions-deploy --policy-name BookInnGitHubActionsDeployPolicy
aws iam delete-role --role-name bookinn-github-actions-deploy
aws iam detach-role-policy --role-name bookinn-lambda-role --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
aws iam delete-role-policy --role-name bookinn-lambda-role --policy-name BookInnBedrockNovaLitePolicy
aws iam delete-role --role-name bookinn-lambda-role
aws logs delete-log-group --region ap-south-1 --log-group-name /aws/lambda/bookinn-api
```
*(Keep the OIDC provider `token.actions.githubusercontent.com` if other repos use it, or delete it via `aws iam delete-open-id-connect-provider` if nothing else uses GitHub OIDC.)*
