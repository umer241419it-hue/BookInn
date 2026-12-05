require("dotenv").config();
const serverless = require("serverless-http");
const connectDB = require("./config/db");
const app = require("./server");

const serverlessHandler = serverless(app, {
  binary: ["image/*"],
});

/**
 * AWS Lambda entrypoint (handler: lambda.handler).
 * Reuses the cached MongoDB connection across warm invocations.
 */
module.exports.handler = async (event, context) => {
  // Prevent Lambda from waiting for Mongoose's connection pool event loop handles
  context.callbackWaitsForEmptyEventLoop = false;
  await connectDB();
  return serverlessHandler(event, context);
};
