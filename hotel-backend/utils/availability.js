const Booking = require("../models/Booking");

const PENDING_BOOKING_TTL_MINUTES = 15;
const PENDING_BOOKING_TTL_MS = PENDING_BOOKING_TTL_MINUTES * 60 * 1000;
const MAX_ACTIVE_UNPAID_HOLDS_PER_USER = 2;

const getPendingHoldCutoff = (now = new Date()) =>
  new Date(now.getTime() - PENDING_BOOKING_TTL_MS);

/**
 * Returns true when an unpaid pending booking has exceeded the 15-minute hold window.
 */
const isBookingHoldExpired = (booking, now = new Date()) => {
  if (!booking) return false;
  if (booking.status !== "pending" || booking.paymentStatus === "paid") {
    return false;
  }
  const createdAt = new Date(booking.createdAt);
  if (isNaN(createdAt.getTime())) return false;
  return createdAt < getPendingHoldCutoff(now);
};

/**
 * MongoDB filter matching bookings that currently hold/block a room:
 * - Confirmed bookings
 * - Paid pending bookings
 * - Unpaid pending bookings created within the last 15 minutes
 */
const getActiveBlockingFilter = (now = new Date()) => {
  const cutoff = getPendingHoldCutoff(now);
  return {
    $or: [
      { status: "confirmed" },
      { status: "pending", paymentStatus: "paid" },
      { status: "pending", createdAt: { $gte: cutoff } },
    ],
  };
};

/**
 * Format a Date as YYYY-MM-DD in Asia/Kolkata (IST).
 */
const getISTDateString = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

/**
 * Resolve a booking's check-in value to a YYYY-MM-DD calendar string.
 * Date-only values stored at midnight UTC preserve their UTC calendar date;
 * non-midnight timestamps are formatted in Asia/Kolkata.
 */
const getCheckInISTDate = (checkIn) => {
  if (typeof checkIn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(checkIn.trim())) {
    return checkIn.trim();
  }
  const parsed = new Date(checkIn);
  if (isNaN(parsed.getTime())) return null;
  if (
    parsed.getUTCHours() === 0 &&
    parsed.getUTCMinutes() === 0 &&
    parsed.getUTCSeconds() === 0 &&
    parsed.getUTCMilliseconds() === 0
  ) {
    return parsed.toISOString().slice(0, 10);
  }
  return getISTDateString(parsed);
};

/**
 * Returns true when today's Asia/Kolkata date is on or after the booking's check-in date.
 */
const isOnOrAfterISTCheckIn = (checkIn, now = new Date()) => {
  const checkInStr = getCheckInISTDate(checkIn);
  if (!checkInStr) return false;
  return getISTDateString(now) >= checkInStr;
};

/**
 * Returns true if the given check-in date falls before today's calendar date in Asia/Kolkata.
 */
const isPastISTDate = (dateInput, now = new Date()) => {
  const todayIST = getISTDateString(now);
  if (typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim() < todayIST;
  }
  const parsed = new Date(dateInput);
  if (isNaN(parsed.getTime())) return true;
  const todayMidnightUTC = new Date(`${todayIST}T00:00:00.000Z`);
  return parsed < todayMidnightUTC;
};

/**
 * Find all room IDs that have an active blocking booking overlapping the given date range.
 *
 * Overlap logic (strict < and >):
 *   An existing booking conflicts when it starts BEFORE the requested checkout
 *   AND ends AFTER the requested checkin.
 *   Same-day checkout/checkin is allowed (checkout morning, checkin afternoon).
 *
 * @param {Date} checkIn          - requested check-in date
 * @param {Date} checkOut         - requested check-out date
 * @param {string|ObjectId|null} excludeBookingId - optional booking ID to exclude
 * @returns {Array<ObjectId>} array of room IDs that are booked (unavailable)
 */
const getBookedRoomIds = async (checkIn, checkOut, excludeBookingId = null) => {
  const query = {
    ...getActiveBlockingFilter(),
    checkIn: { $lt: checkOut },   // existing starts before our checkout
    checkOut: { $gt: checkIn },   // existing ends after our checkin
  };

  if (excludeBookingId) {
    query._id = { $ne: excludeBookingId };
  }

  const conflictingBookings = await Booking.find(query).select("roomId");

  return conflictingBookings
    .map((b) => b.roomId)
    .filter(Boolean);
};

/**
 * Map Razorpay refund API statuses to Booking Mongoose Schema enum values.
 */
const mapRazorpayRefundStatus = (razorpayStatus) => {
  if (!razorpayStatus) return "processing";
  const status = razorpayStatus.toString().toLowerCase().trim();
  if (status === "processed") return "processed";
  if (status === "failed") return "failed";
  if (status === "pending") return "pending";
  return "processing";
};

module.exports = {
  PENDING_BOOKING_TTL_MINUTES,
  PENDING_BOOKING_TTL_MS,
  MAX_ACTIVE_UNPAID_HOLDS_PER_USER,
  getPendingHoldCutoff,
  isBookingHoldExpired,
  getActiveBlockingFilter,
  getISTDateString,
  getCheckInISTDate,
  isOnOrAfterISTCheckIn,
  isPastISTDate,
  getBookedRoomIds,
  mapRazorpayRefundStatus,
};
