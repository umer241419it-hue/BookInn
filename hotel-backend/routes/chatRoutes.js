const express = require("express");
const router = express.Router();
const { handleChat } = require("../controllers/chatController");
const { protect } = require("../middleware/auth");

// POST /api/chat (Protected — requires logged-in user)
router.post("/", protect, handleChat);

module.exports = router;
