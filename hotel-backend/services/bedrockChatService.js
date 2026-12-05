const fs = require("fs");
const path = require("path");
const {
  BedrockRuntimeClient,
  ConverseCommand,
} = require("@aws-sdk/client-bedrock-runtime");
const Room = require("../models/Room");
const Booking = require("../models/Booking");
const {
  getBookedRoomIds,
  getISTDateString,
  isPastISTDate,
  isBookingHoldExpired,
  getPendingHoldCutoff,
  MAX_ACTIVE_UNPAID_HOLDS_PER_USER,
} = require("../utils/availability");

const MAX_MESSAGE_LENGTH = 500;
const MAX_HISTORY_MESSAGES = 8;
const MAX_OUTPUT_TOKENS = 512;
const MAX_TOOL_ROUNDS = 3;

const HELP_PATH = path.join(__dirname, "help.md");
let cachedHelpText = null;

const getHelpText = () => {
  if (cachedHelpText === null) {
    cachedHelpText = fs.readFileSync(HELP_PATH, "utf8");
  }
  return cachedHelpText;
};

const isValidYYYYMMDD = (val) => {
  if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    return false;
  }
  const [y, m, d] = val.trim().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
};

/**
 * Sanitizes client-supplied chat history.
 * Untrusted browser input may ONLY contain plain text for "user" or "assistant" turns;
 * toolUse / toolResult / system / non-string payloads are stripped.
 * Guarantees strict user/assistant alternation and never ends with a "user" turn
 * so appending the new user message always forms a valid Bedrock Converse sequence.
 */
const sanitizeHistory = (rawHistory) => {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned = [];

  for (const item of rawHistory) {
    if (!item || typeof item !== "object") continue;
    const role = item.role;
    if (role !== "user" && role !== "assistant") continue;
    if (typeof item.content !== "string") continue;

    const text = item.content.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!text) continue;

    // Bedrock Converse expects alternating user/assistant turns starting with user
    if (cleaned.length === 0 && role !== "user") continue;
    if (cleaned.length > 0 && cleaned[cleaned.length - 1].role === role) continue;

    cleaned.push({ role, content: text });
  }

  const sliced = cleaned.slice(-MAX_HISTORY_MESSAGES);
  while (sliced.length > 0 && sliced[0].role !== "user") {
    sliced.shift();
  }
  while (sliced.length > 0 && sliced[sliced.length - 1].role === "user") {
    sliced.pop();
  }

  return sliced;
};

const TOOL_CONFIG = {
  tools: [
    {
      toolSpec: {
        name: "search_available_rooms",
        description:
          "Search BookInn room categories for availability by check-in date, check-out date, guest count, and optional maximum nightly budget in INR.",
        inputSchema: {
          json: {
            type: "object",
            properties: {
              checkIn: {
                type: "string",
                description: "Check-in date in YYYY-MM-DD format (not in the past).",
              },
              checkOut: {
                type: "string",
                description: "Check-out date in YYYY-MM-DD format (must be after checkIn).",
              },
              guests: {
                type: "integer",
                description: "Optional minimum guest capacity required (1 to 20).",
              },
              maxPrice: {
                type: "number",
                description: "Optional maximum nightly price in INR.",
              },
            },
            required: ["checkIn", "checkOut"],
          },
        },
      },
    },
    {
      toolSpec: {
        name: "get_my_bookings",
        description:
          "Fetch the currently logged-in user's own bookings and statuses. Never accepts a user ID.",
        inputSchema: {
          json: {
            type: "object",
            properties: {},
          },
        },
      },
    },
    {
      toolSpec: {
        name: "prepare_booking_draft",
        description:
          "Validate booking inputs, verify room availability, and calculate the server-side price for a booking draft card that the user must explicitly Confirm in the UI. Never creates a booking or payment.",
        inputSchema: {
          json: {
            type: "object",
            properties: {
              roomType: {
                type: "string",
                description: "Exact room category name, e.g. Deluxe, Single, Double.",
              },
              checkIn: {
                type: "string",
                description: "Check-in date in YYYY-MM-DD format.",
              },
              checkOut: {
                type: "string",
                description: "Check-out date in YYYY-MM-DD format.",
              },
              guestName: {
                type: "string",
                description: "Guest full name.",
              },
              guestPhone: {
                type: "string",
                description: "Guest contact phone number.",
              },
            },
            required: ["roomType", "checkIn", "checkOut", "guestName", "guestPhone"],
          },
        },
      },
    },
  ],
};

const buildSystemPrompt = (todayIST) => `You are the BookInn hotel booking assistant.
Today's date in Asia/Kolkata (IST) is ${todayIST}.

STRICT RULES:
1. Answer questions about BookInn ONLY using the Help Guide below and results returned by your tools. If an answer is not in the Help Guide or a tool result, say plainly that you do not know.
2. When check-in or check-out dates are missing or unclear (e.g. "this weekend" without exact dates, or missing year/month), ask the user to confirm exact YYYY-MM-DD dates instead of guessing.
3. Never invent room prices, room counts, availability, or booking statuses — always call a tool first.
4. You can NEVER create a booking, take payment, cancel a booking, issue a refund, change profile/passwords, or run any admin action.
   - To book: gather roomType, checkIn, checkOut, guestName, and guestPhone, then call prepare_booking_draft. Tell the user to review the draft card and click Confirm to create the booking and pay via Razorpay.
   - To cancel or request a refund: explain clearly that cancellations and refunds cannot be done in chat and direct the user to My Bookings (/bookings) -> Booked tab -> Cancel Reservation -> Confirm Cancellation.
5. Keep replies concise, helpful, and in plain language.

=== BOOKINN HELP GUIDE ===
${getHelpText()}`;

const executeTool = async ({ toolName, input, userId, now }) => {
  const safeInput = input && typeof input === "object" ? input : {};

  if (toolName === "search_available_rooms") {
    const checkIn = typeof safeInput.checkIn === "string" ? safeInput.checkIn.trim() : "";
    const checkOut = typeof safeInput.checkOut === "string" ? safeInput.checkOut.trim() : "";

    if (!isValidYYYYMMDD(checkIn) || !isValidYYYYMMDD(checkOut)) {
      return { error: "checkIn and checkOut must be valid dates in YYYY-MM-DD format." };
    }
    if (isPastISTDate(checkIn, now)) {
      return { error: "Check-in date cannot be in the past (Asia/Kolkata)." };
    }

    const checkInDate = new Date(`${checkIn}T00:00:00.000Z`);
    const checkOutDate = new Date(`${checkOut}T00:00:00.000Z`);
    if (checkOutDate <= checkInDate) {
      return { error: "checkOut must be after checkIn." };
    }

    let minGuests = 1;
    if (safeInput.guests !== undefined && safeInput.guests !== null) {
      const g = Number(safeInput.guests);
      if (!Number.isInteger(g) || g < 1 || g > 20) {
        return { error: "guests must be an integer between 1 and 20." };
      }
      minGuests = g;
    }

    let maxPrice = null;
    if (safeInput.maxPrice !== undefined && safeInput.maxPrice !== null) {
      const p = Number(safeInput.maxPrice);
      if (!Number.isFinite(p) || p <= 0 || p > 1000000) {
        return { error: "maxPrice must be a positive number in INR." };
      }
      maxPrice = p;
    }

    const nights = Math.max(
      1,
      Math.ceil((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24))
    );

    const [allRooms, bookedRoomIds] = await Promise.all([
      Room.find(),
      getBookedRoomIds(checkInDate, checkOutDate),
    ]);

    const bookedSet = new Set(bookedRoomIds.map((id) => id.toString()));
    const byType = new Map();

    for (const room of allRooms) {
      const key = room.type;
      if (!byType.has(key)) {
        byType.set(key, {
          type: room.type,
          pricePerNightINR: room.price,
          capacity: room.capacity,
          totalCount: 0,
          availableCount: 0,
        });
      }
      const entry = byType.get(key);
      entry.totalCount += 1;
      if (!bookedSet.has(room._id.toString())) {
        entry.availableCount += 1;
      }
    }

    const matching = [...byType.values()]
      .filter((r) => r.availableCount > 0)
      .filter((r) => r.capacity >= minGuests)
      .filter((r) => (maxPrice === null ? true : r.pricePerNightINR <= maxPrice))
      .map((r) => ({
        ...r,
        nights,
        estimatedTotalINR: nights * r.pricePerNightINR,
      }));

    return {
      checkIn,
      checkOut,
      nights,
      availableRoomTypes: matching,
    };
  }

  if (toolName === "get_my_bookings") {
    // Always scope strictly by the authenticated user's JWT userId
    const bookings = await Booking.find({ userId })
      .sort({ createdAt: -1 })
      .limit(10)
      .populate("roomId", "type price capacity");

    const sanitized = bookings.map((b) => {
      const checkInStr = b.checkIn ? new Date(b.checkIn).toISOString().slice(0, 10) : null;
      const checkOutStr = b.checkOut ? new Date(b.checkOut).toISOString().slice(0, 10) : null;
      const nights =
        b.checkIn && b.checkOut
          ? Math.max(1, Math.ceil((new Date(b.checkOut) - new Date(b.checkIn)) / (1000 * 60 * 60 * 24)))
          : null;
      const estimatedPrice =
        b.amountPaid || (nights && b.roomId?.price ? nights * b.roomId.price : null);

      return {
        roomType: b.roomId?.type || "Unknown",
        checkIn: checkInStr,
        checkOut: checkOutStr,
        nights,
        guestName: b.guestName,
        status: b.status,
        paymentStatus: b.paymentStatus,
        refundStatus: b.refundStatus || "none",
        holdExpired: isBookingHoldExpired(b, now),
        amountINR: estimatedPrice,
      };
    });

    return { bookings: sanitized };
  }

  if (toolName === "prepare_booking_draft") {
    const roomTypeInput = typeof safeInput.roomType === "string" ? safeInput.roomType.trim() : "";
    const checkIn = typeof safeInput.checkIn === "string" ? safeInput.checkIn.trim() : "";
    const checkOut = typeof safeInput.checkOut === "string" ? safeInput.checkOut.trim() : "";
    const guestName = typeof safeInput.guestName === "string" ? safeInput.guestName.trim() : "";
    const guestPhone = typeof safeInput.guestPhone === "string" ? safeInput.guestPhone.trim() : "";

    if (!roomTypeInput || roomTypeInput.length > 80) {
      return { error: "A valid roomType is required." };
    }
    if (!isValidYYYYMMDD(checkIn) || !isValidYYYYMMDD(checkOut)) {
      return { error: "checkIn and checkOut must be valid dates in YYYY-MM-DD format." };
    }
    if (isPastISTDate(checkIn, now)) {
      return { error: "Check-in date cannot be in the past (Asia/Kolkata)." };
    }
    const checkInDate = new Date(`${checkIn}T00:00:00.000Z`);
    const checkOutDate = new Date(`${checkOut}T00:00:00.000Z`);
    if (checkOutDate <= checkInDate) {
      return { error: "checkOut must be after checkIn." };
    }
    if (guestName.length < 2 || guestName.length > 100) {
      return { error: "guestName must be between 2 and 100 characters." };
    }
    if (!/^[+\d\s()-]{7,20}$/.test(guestPhone)) {
      return { error: "guestPhone must be a valid phone number (7 to 20 characters)." };
    }

    const activeUnpaidHolds = await Booking.countDocuments({
      userId,
      status: "pending",
      paymentStatus: { $ne: "paid" },
      createdAt: { $gte: getPendingHoldCutoff(now) },
    });
    if (activeUnpaidHolds >= MAX_ACTIVE_UNPAID_HOLDS_PER_USER) {
      return {
        error: `You already have ${MAX_ACTIVE_UNPAID_HOLDS_PER_USER} active unpaid booking holds. Complete payment or cancel an unpaid booking on My Bookings first.`,
      };
    }

    const allRooms = await Room.find();
    const matchingRooms = allRooms.filter(
      (r) => r.type && r.type.toLowerCase() === roomTypeInput.toLowerCase()
    );
    if (matchingRooms.length === 0) {
      return { error: `Room category '${roomTypeInput}' was not found.` };
    }

    const bookedIds = await getBookedRoomIds(checkInDate, checkOutDate);
    const bookedSet = new Set(bookedIds.map((id) => id.toString()));
    const availableRoom = matchingRooms.find((r) => !bookedSet.has(r._id.toString()));

    if (!availableRoom) {
      return {
        error: `No '${matchingRooms[0].type}' rooms are available from ${checkIn} to ${checkOut}.`,
      };
    }

    const nights = Math.max(
      1,
      Math.ceil((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24))
    );
    const totalPriceINR = nights * availableRoom.price;

    const draft = {
      roomType: availableRoom.type,
      capacity: availableRoom.capacity,
      checkIn,
      checkOut,
      nights,
      pricePerNightINR: availableRoom.price,
      totalPriceINR,
      guestName,
      guestPhone,
    };

    return {
      draftReady: true,
      draft,
      note: "This is a draft only. Nothing has been booked. The user must click Confirm in the UI to create the booking and pay.",
    };
  }

  return { error: `Unknown tool '${toolName}'.` };
};

const defaultSendConverse = async (params) => {
  const region = process.env.BEDROCK_REGION || process.env.AWS_REGION || "ap-south-1";
  const client = new BedrockRuntimeClient({ region });
  return client.send(new ConverseCommand(params));
};

const stripThinkingTags = (text) =>
  String(text || "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
    .replace(/<thinking>[\s\S]*$/gi, "")
    .trim();

const extractTextFromContent = (contentBlocks) => {
  if (!Array.isArray(contentBlocks)) return "";
  const raw = contentBlocks
    .filter((b) => typeof b?.text === "string")
    .map((b) => b.text)
    .join("\n");
  return stripThinkingTags(raw);
};

const createBedrockChatService = ({ sendConverse = defaultSendConverse } = {}) => {
  const runChatTurn = async ({ userId, message, history = [], now = new Date() }) => {
    const modelId = (process.env.BEDROCK_MODEL_ID || "").trim();
    if (!modelId) {
      const err = new Error("BEDROCK_MODEL_ID is not configured");
      err.code = "BEDROCK_NOT_CONFIGURED";
      throw err;
    }

    const sanitizedHistory = sanitizeHistory(history);
    const messages = [
      ...sanitizedHistory.map((m) => ({
        role: m.role,
        content: [{ text: m.content }],
      })),
      {
        role: "user",
        content: [{ text: message }],
      },
    ];

    const todayIST = getISTDateString(now);
    const systemPrompt = buildSystemPrompt(todayIST);
    let bookingDraft = null;

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const response = await sendConverse({
        modelId,
        system: [{ text: systemPrompt }],
        messages,
        toolConfig: TOOL_CONFIG,
        inferenceConfig: {
          maxTokens: MAX_OUTPUT_TOKENS,
          temperature: 0.2,
        },
      });

      const assistantMsg = response?.output?.message;
      const contentBlocks = assistantMsg?.content || [];
      const stopReason = response?.stopReason;

      const toolUses = contentBlocks.filter((block) => block && block.toolUse);

      if (stopReason !== "tool_use" || toolUses.length === 0) {
        const reply =
          extractTextFromContent(contentBlocks) ||
          "I could not generate a response right now. Please try rephrasing your question.";
        return { reply, bookingDraft };
      }

      if (round === MAX_TOOL_ROUNDS) {
        return {
          reply:
            "I reached the tool lookup limit for this message. Please ask a simpler or more specific question.",
          bookingDraft,
        };
      }

      messages.push({
        role: "assistant",
        content: contentBlocks,
      });

      const toolResultBlocks = [];
      for (const block of toolUses) {
        const { toolUseId, name, input } = block.toolUse;
        const result = await executeTool({ toolName: name, input, userId, now });

        if (name === "prepare_booking_draft" && result?.draftReady && result?.draft) {
          bookingDraft = result.draft;
        }

        toolResultBlocks.push({
          toolResult: {
            toolUseId,
            content: [{ json: result }],
            status: result?.error ? "error" : "success",
          },
        });
      }

      messages.push({
        role: "user",
        content: toolResultBlocks,
      });
    }

    return {
      reply: "I could not finish processing that request. Please try again.",
      bookingDraft,
    };
  };

  return { runChatTurn };
};

module.exports = {
  MAX_MESSAGE_LENGTH,
  MAX_HISTORY_MESSAGES,
  MAX_OUTPUT_TOKENS,
  MAX_TOOL_ROUNDS,
  sanitizeHistory,
  executeTool,
  createBedrockChatService,
};
