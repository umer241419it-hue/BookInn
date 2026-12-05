const { consumeChatQuota } = require("../models/ChatUsage");
const {
  MAX_MESSAGE_LENGTH,
  createBedrockChatService,
} = require("../services/bedrockChatService");

const createChatController = ({
  chatService = createBedrockChatService(),
  quotaFn = consumeChatQuota,
} = {}) => {
  const handleChat = async (req, res) => {
    try {
      const rawMessage = req.body?.message;
      const rawHistory = req.body?.history;

      if (typeof rawMessage !== "string" || !rawMessage.trim()) {
        return res.status(400).json({ error: "Message is required." });
      }

      const trimmedMessage = rawMessage.trim();
      if (trimmedMessage.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
          error: `Message is too long. Please keep messages under ${MAX_MESSAGE_LENGTH} characters.`,
        });
      }

      if (!process.env.BEDROCK_MODEL_ID || !process.env.BEDROCK_MODEL_ID.trim()) {
        return res.status(503).json({
          error:
            "The chat assistant is not configured yet. You can still search rooms, book, and manage reservations directly on BookInn.",
        });
      }

      // Enforce per-user (default 10/day) and app-wide (default 50/day) MongoDB counters
      const quota = await quotaFn(req.user.id);
      if (!quota.allowed) {
        return res.status(429).json({
          error: quota.error,
          reason: quota.reason,
        });
      }

      const result = await chatService.runChatTurn({
        userId: req.user.id,
        message: trimmedMessage,
        history: rawHistory,
      });

      return res.status(200).json({
        reply: result.reply,
        bookingDraft: result.bookingDraft || null,
        cancellationDraft: result.cancellationDraft || null,
        usage: {
          userRemaining: quota.userRemaining,
          userLimit: quota.userLimit,
          globalRemaining: quota.globalRemaining,
          globalLimit: quota.globalLimit,
        },
      });
    } catch (error) {
      console.error("Chat error:", error.name, error.message);
      return res.status(503).json({
        error:
          "The chat assistant is temporarily unavailable. You can still search rooms, book, and manage reservations directly on BookInn.",
      });
    }
  };

  return { handleChat };
};

const defaultController = createChatController();

module.exports = {
  handleChat: defaultController.handleChat,
  createChatController,
};
