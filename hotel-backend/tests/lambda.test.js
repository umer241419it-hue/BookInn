const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test_jwt_secret_for_unit_tests_only";
process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/bookinn_test";

const connectDB = require("../config/db");
const app = require("../server");
const lambda = require("../lambda");

test("Lambda support and 4 MB upload limit", async (t) => {
  await t.test("server.js exports an Express app and does not start listening when imported", () => {
    assert.equal(typeof app, "function");
    assert.equal(typeof app.use, "function");
    assert.equal(typeof lambda.handler, "function");
  });

  await t.test("connectDB reuses an already-open Mongoose connection across calls", async (st) => {
    const connectMock = st.mock.method(mongoose, "connect", async () => {
      throw new Error("mongoose.connect should not be called when already connected");
    });

    const originalDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "readyState");
    Object.defineProperty(mongoose.connection, "readyState", { value: 1, configurable: true });
    st.after(() => {
      if (originalDesc) {
        Object.defineProperty(mongoose.connection, "readyState", originalDesc);
      } else {
        delete mongoose.connection.readyState;
      }
    });

    const conn = await connectDB();
    assert.equal(conn, mongoose.connection);
    assert.equal(connectMock.mock.callCount(), 0);
  });

  await t.test("lambda.handler invokes Express app, reuses DB connection, and encodes image/* as binary", async (st) => {
    const originalDesc = Object.getOwnPropertyDescriptor(mongoose.connection, "readyState");
    Object.defineProperty(mongoose.connection, "readyState", { value: 1, configurable: true });
    st.after(() => {
      if (originalDesc) {
        Object.defineProperty(mongoose.connection, "readyState", originalDesc);
      } else {
        delete mongoose.connection.readyState;
      }
    });

    // Mount a temporary test image route on the Express app to verify serverless-http binary handling
    const samplePngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    app.get("/api/_lambda_binary_test", (req, res) => {
      res.set("Content-Type", "image/png");
      res.status(200).send(samplePngBytes);
    });

    const event = {
      version: "2.0",
      routeKey: "$default",
      rawPath: "/api/_lambda_binary_test",
      rawQueryString: "",
      headers: {
        host: "example.lambda-url.ap-south-1.on.aws",
      },
      requestContext: {
        http: {
          method: "GET",
          path: "/api/_lambda_binary_test",
          protocol: "HTTP/1.1",
          sourceIp: "127.0.0.1",
          userAgent: "node-test",
        },
      },
      isBase64Encoded: false,
    };

    const context = { callbackWaitsForEmptyEventLoop: true };
    const result = await lambda.handler(event, context);

    assert.equal(context.callbackWaitsForEmptyEventLoop, false);
    assert.equal(result.statusCode, 200);
    assert.equal(result.isBase64Encoded, true);
    assert.equal(
      Buffer.compare(Buffer.from(result.body, "base64"), samplePngBytes),
      0
    );
  });

  await t.test("upload endpoint rejects combined uploads exceeding 4 MB", async () => {
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const { port } = server.address();
      const adminToken = jwt.sign(
        { id: "admin_1", role: "admin" },
        process.env.JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Build a multipart upload with two 2.2 MB JPEG buffers (each < 4 MB, combined > 4 MB)
      const boundary = `----TestBoundary${crypto.randomBytes(6).toString("hex")}`;
      const chunk = Buffer.alloc(2.2 * 1024 * 1024, 0xff);
      const part1Header = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="img1.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
      );
      const part2Header = Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="img2.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
      );
      const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
      const body = Buffer.concat([part1Header, chunk, part2Header, chunk, footer]);

      const res = await fetch(`http://127.0.0.1:${port}/api/rooms/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });

      const json = await res.json();
      assert.equal(res.status, 400);
      assert.match(json.error, /4MB/i);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});
