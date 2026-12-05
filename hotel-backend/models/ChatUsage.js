const mongoose = require("mongoose");
const { getISTDateString } = require("../utils/availability");

const chatUsageSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
    },
    scope: {
      type: String,
      enum: ["user", "global"],
      required: true,
    },
    date: {
      type: String,
      required: true,
    },
    count: {
      type: Number,
      default: 0,
      min: 0,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

// Automatically clean up old daily counters after 7 days
chatUsageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ChatUsage = mongoose.model("ChatUsage", chatUsageSchema);

const parsePositiveLimit = (rawValue, fallback) => {
  const parsed = Number.parseInt(rawValue, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const getChatRateLimits = () => ({
  userDailyLimit: parsePositiveLimit(process.env.CHAT_USER_DAILY_LIMIT, 10),
  globalDailyLimit: parsePositiveLimit(process.env.CHAT_GLOBAL_DAILY_LIMIT, 50),
});

/**
 * Atomically ensures a counter document exists for `key` and increments it
 * only if its current count is strictly below `limit`.
 */
const tryIncrementCounter = async ({ key, scope, dateStr, limit, expiresAt }) => {
  try {
    await ChatUsage.updateOne(
      { key },
      { $setOnInsert: { key, scope, date: dateStr, count: 0, expiresAt } },
      { upsert: true }
    );
  } catch (err) {
    // Ignore duplicate key error when two concurrent requests initialize the same key
    if (err.code !== 11000) {
      throw err;
    }
  }

  return ChatUsage.findOneAndUpdate(
    { key, count: { $lt: limit } },
    { $inc: { count: 1 } },
    { new: true }
  );
};

/**
 * Checks and consumes 1 chat message against both the per-user daily cap and
 * the app-wide daily cap stored in MongoDB (date partitioned in Asia/Kolkata).
 */
const consumeChatQuota = async (userId, now = new Date()) => {
  const { userDailyLimit, globalDailyLimit } = getChatRateLimits();
  const dateStr = getISTDateString(now);
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  const userKey = `user:${userId.toString()}:${dateStr}`;
  const globalKey = `global:${dateStr}`;

  const updatedUser = await tryIncrementCounter({
    key: userKey,
    scope: "user",
    dateStr,
    limit: userDailyLimit,
    expiresAt,
  });

  if (!updatedUser) {
    return {
      allowed: false,
      reason: "user_limit",
      limit: userDailyLimit,
      error: `Daily chat limit reached (${userDailyLimit} messages per day). Please try again tomorrow.`,
    };
  }

  const updatedGlobal = await tryIncrementCounter({
    key: globalKey,
    scope: "global",
    dateStr,
    limit: globalDailyLimit,
    expiresAt,
  });

  if (!updatedGlobal) {
    // Refund the user's slot since the global cap blocked the request
    await ChatUsage.updateOne({ key: userKey, count: { $gt: 0 } }, { $inc: { count: -1 } });
    return {
      allowed: false,
      reason: "global_limit",
      limit: globalDailyLimit,
      error: `BookInn's assistant has reached its daily capacity (${globalDailyLimit} messages today). Please try again tomorrow or browse rooms directly on the site.`,
    };
  }

  return {
    allowed: true,
    userRemaining: Math.max(0, userDailyLimit - updatedUser.count),
    userLimit: userDailyLimit,
    globalRemaining: Math.max(0, globalDailyLimit - updatedGlobal.count),
    globalLimit: globalDailyLimit,
  };
};

module.exports = {
  ChatUsage,
  getChatRateLimits,
  consumeChatQuota,
};
