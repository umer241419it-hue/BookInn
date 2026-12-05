const mongoose = require("mongoose");
const { resetBucket } = require("./gridfs");

let connectionPromise = null;

/**
 * Connects to MongoDB using Mongoose and reuses existing/in-flight connections
 * across warm AWS Lambda invocations as well as standard Express server runs.
 */
const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI environment variable is not set.");
  }

  if (!connectionPromise) {
    resetBucket();
    connectionPromise = mongoose
      .connect(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 5000,
      })
      .then((conn) => {
        console.log(`MongoDB connected: ${conn.connection.host}`);
        return conn.connection;
      })
      .catch((error) => {
        connectionPromise = null;
        console.error(`DB connection failed: ${error.message}`);
        throw error;
      });
  }

  return connectionPromise;
};

module.exports = connectDB;
