const Razorpay = require("razorpay");
const crypto = require("crypto");
const Booking = require("../models/Booking");

// Helper to get Razorpay instance
const getRazorpayInstance = () => {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;

  if (!key_id || !key_secret || key_id.includes("YOUR_KEY_ID")) {
    throw new Error(
      "Razorpay API keys are not configured. Please add valid RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to your .env file."
    );
  }

  return new Razorpay({ key_id, key_secret });
};

// POST /api/payments/create-order (Protected)
const createOrder = async (req, res) => {
  try {
    const { bookingId } = req.body;

    if (!bookingId) {
      return res.status(400).json({ error: "bookingId is required to create a payment order" });
    }

    const booking = await Booking.findById(bookingId).populate("roomId");
    if (!booking) {
      return res.status(404).json({ error: "Booking not found" });
    }

    // Only the booking's owner may create a payment order for it
    if (!booking.userId || booking.userId.toString() !== req.user.id.toString()) {
      return res.status(403).json({ error: "Not authorized to pay for this booking" });
    }

    if (!booking.roomId || !booking.roomId.price) {
      return res.status(400).json({ error: "Valid booking room details are required to calculate payment amount" });
    }

    // Always calculate the amount server-side from the booking; ignore any client-supplied amount
    const checkInDate = new Date(booking.checkIn);
    const checkOutDate = new Date(booking.checkOut);
    const nights = Math.max(
      1,
      Math.ceil((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24))
    );
    const finalAmountInINR = nights * booking.roomId.price;

    if (!finalAmountInINR || isNaN(finalAmountInINR) || finalAmountInINR <= 0) {
      return res.status(400).json({ error: "Valid booking amount could not be determined" });
    }

    // Razorpay amount is in paise (1 INR = 100 paise)
    const amountInPaise = Math.round(finalAmountInINR * 100);

    const razorpay = getRazorpayInstance();

    const options = {
      amount: amountInPaise,
      currency: "INR",
      receipt: `receipt_${bookingId}`,
      notes: {
        bookingId: bookingId.toString(),
      },
    };

    const order = await razorpay.orders.create(options);

    booking.razorpayOrderId = order.id;
    await booking.save();

    res.status(201).json({
      success: true,
      order,
      keyId: process.env.RAZORPAY_KEY_ID,
      amountINR: finalAmountInINR,
    });
  } catch (error) {
    console.error("Create Razorpay Order Error:", error);
    res.status(500).json({ error: error.message || "Failed to create Razorpay order" });
  }
};

// POST /api/payments/verify (Protected)
const verifyPayment = async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, bookingId } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        error: "Missing required payment verification parameters (razorpay_order_id, razorpay_payment_id, razorpay_signature)",
      });
    }

    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret || keySecret.includes("YOUR_KEY_SECRET")) {
      return res.status(500).json({
        error: "Razorpay Key Secret is not configured in server .env file",
      });
    }

    // Find target booking before verifying signature so we enforce ownership and order matching
    let booking = null;
    if (bookingId) {
      booking = await Booking.findById(bookingId).populate("roomId");
    } else {
      booking = await Booking.findOne({ razorpayOrderId: razorpay_order_id }).populate("roomId");
    }

    if (!booking) {
      return res.status(404).json({ error: "Booking not found" });
    }

    // Only the booking's owner may verify payment for it
    if (!booking.userId || booking.userId.toString() !== req.user.id.toString()) {
      return res.status(403).json({ error: "Not authorized to verify payment for this booking" });
    }

    // Reject if the submitted Razorpay order ID does not match the booking's stored order ID
    if (!booking.razorpayOrderId || booking.razorpayOrderId !== razorpay_order_id) {
      return res.status(400).json({
        success: false,
        error: "Razorpay order ID does not match the booking's stored order ID",
      });
    }

    // Cryptographic HMAC SHA256 verification algorithm as per Razorpay documentation
    const body = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(body.toString())
      .digest("hex");

    const isSignatureValid =
      expectedSignature.length === razorpay_signature.length &&
      crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(razorpay_signature));

    if (isSignatureValid) {
      booking.paymentStatus = "paid";
      booking.status = "confirmed";
      booking.razorpayOrderId = razorpay_order_id;
      booking.razorpayPaymentId = razorpay_payment_id;

      // Calculate and store captured amountPaid from booking details
      if (booking.roomId && booking.roomId.price) {
        const checkInDate = new Date(booking.checkIn);
        const checkOutDate = new Date(booking.checkOut);
        const nights = Math.max(1, Math.ceil((checkOutDate - checkInDate) / (1000 * 60 * 60 * 24)));
        booking.amountPaid = nights * booking.roomId.price;
      }

      await booking.save();

      return res.status(200).json({
        success: true,
        message: "Payment verified successfully",
        booking,
      });
    } else {
      booking.paymentStatus = "failed";
      await booking.save();

      return res.status(400).json({
        success: false,
        error: "Invalid payment signature verification failed",
        booking,
      });
    }
  } catch (error) {
    console.error("Verify Payment Error:", error);
    res.status(500).json({ error: error.message || "Payment verification failed server-side" });
  }
};

module.exports = { createOrder, verifyPayment };
