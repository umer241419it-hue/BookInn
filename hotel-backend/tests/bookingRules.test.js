const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test_jwt_secret_for_unit_tests_only";
process.env.RAZORPAY_KEY_ID = "rzp_test_unit_mock_key";
process.env.RAZORPAY_KEY_SECRET = "test_razorpay_secret_for_unit_tests";

let mockRefundImpl = async () => ({
  id: "rfnd_auto_mock_1",
  status: "processed",
  amount: 400000,
});

const razorpayModulePath = require.resolve("razorpay");
require.cache[razorpayModulePath] = {
  id: razorpayModulePath,
  filename: razorpayModulePath,
  loaded: true,
  exports: function MockRazorpay() {
    return {
      orders: {
        create: async (opts) => ({ id: "order_mock_new", amount: opts.amount, currency: "INR" }),
      },
      payments: {
        refund: (paymentId, opts) => mockRefundImpl(paymentId, opts),
      },
    };
  },
};

const Booking = require("../models/Booking");
const Room = require("../models/Room");
const bookingRoutes = require("../routes/bookingRoutes");
const paymentRoutes = require("../routes/paymentRoutes");
const {
  getISTDateString,
  isPastISTDate,
  isBookingHoldExpired,
  getBookedRoomIds,
} = require("../utils/availability");

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use("/api/bookings", bookingRoutes);
  app.use("/api/payments", paymentRoutes);

  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function makeAuthHeader(userId, role = "user") {
  const token = jwt.sign({ id: userId, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
  return { Authorization: `Bearer ${token}` };
}

test("Booking rules: past dates, 15m hold, max 2 unpaid holds, and auto-refund", async (t) => {
  const srv = await startTestServer();
  t.after(async () => {
    await srv.close();
  });

  await t.test("date helpers reject yesterday in IST and allow today in IST", () => {
    const now = new Date("2026-12-05T06:00:00.000Z"); // 11:30 AM IST on 2026-12-05
    assert.equal(getISTDateString(now), "2026-12-05");
    assert.equal(isPastISTDate("2026-12-04", now), true);
    assert.equal(isPastISTDate("2026-12-05", now), false);
    assert.equal(isPastISTDate("2026-12-06", now), false);
  });

  await t.test("isBookingHoldExpired detects unpaid pending holds older than 15 minutes", () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    const twentyMinsAgo = new Date("2026-12-05T11:40:00.000Z");
    const fiveMinsAgo = new Date("2026-12-05T11:55:00.000Z");

    assert.equal(
      isBookingHoldExpired({ status: "pending", paymentStatus: "pending", createdAt: twentyMinsAgo }, now),
      true
    );
    assert.equal(
      isBookingHoldExpired({ status: "pending", paymentStatus: "failed", createdAt: twentyMinsAgo }, now),
      true
    );
    assert.equal(
      isBookingHoldExpired({ status: "pending", paymentStatus: "pending", createdAt: fiveMinsAgo }, now),
      false
    );
    assert.equal(
      isBookingHoldExpired({ status: "pending", paymentStatus: "paid", createdAt: twentyMinsAgo }, now),
      false
    );
    assert.equal(
      isBookingHoldExpired({ status: "confirmed", paymentStatus: "paid", createdAt: twentyMinsAgo }, now),
      false
    );
  });

  await t.test("getBookedRoomIds queries only confirmed, paid, or non-expired pending bookings", async (st) => {
    let capturedQuery = null;
    st.mock.method(Booking, "find", (query) => {
      capturedQuery = query;
      return {
        select: async () => [{ roomId: "room_1" }],
      };
    });

    const ids = await getBookedRoomIds(new Date("2026-12-10"), new Date("2026-12-12"));
    assert.deepEqual(ids, ["room_1"]);
    assert.ok(Array.isArray(capturedQuery.$or));
    assert.deepEqual(capturedQuery.$or[0], { status: "confirmed" });
    assert.deepEqual(capturedQuery.$or[1], { status: "pending", paymentStatus: "paid" });
    assert.equal(capturedQuery.$or[2].status, "pending");
    assert.ok(capturedQuery.$or[2].createdAt.$gte instanceof Date);
  });

  await t.test("createBooking rejects past check-in date", async (st) => {
    let bookingCreated = false;
    st.mock.method(Booking, "create", async () => {
      bookingCreated = true;
      return {};
    });

    const res = await fetch(`${srv.baseUrl}/api/bookings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_1"),
      },
      body: JSON.stringify({
        roomType: "Deluxe",
        guestName: "Test Guest",
        guestPhone: "9876543210",
        checkIn: "2020-01-01",
        checkOut: "2020-01-03",
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 400);
    assert.match(body.error, /past/i);
    assert.equal(bookingCreated, false);
  });

  await t.test("createBooking rejects a 3rd active unpaid hold for the same user", async (st) => {
    let bookingCreated = false;
    st.mock.method(Booking, "countDocuments", async () => 2);
    st.mock.method(Booking, "create", async () => {
      bookingCreated = true;
      return {};
    });

    const futureIn = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const futureOut = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const res = await fetch(`${srv.baseUrl}/api/bookings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_hoarder"),
      },
      body: JSON.stringify({
        roomType: "Deluxe",
        guestName: "Test Guest",
        guestPhone: "9876543210",
        checkIn: futureIn,
        checkOut: futureOut,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 400);
    assert.match(body.error, /2 active unpaid/i);
    assert.equal(bookingCreated, false);
  });

  await t.test("createBooking succeeds for future check-in when user has fewer than 2 unpaid holds", async (st) => {
    st.mock.method(Booking, "countDocuments", async () => 1);
    st.mock.method(Room, "find", async () => [{ _id: "room_deluxe_1", type: "Deluxe", price: 3000 }]);
    st.mock.method(Booking, "find", () => ({ select: async () => [] }));
    st.mock.method(Booking, "create", async (doc) => ({ _id: "booking_new_1", ...doc }));
    st.mock.method(Booking, "findById", () => ({
      populate: async () => ({ _id: "booking_new_1", status: "pending", paymentStatus: "pending" }),
    }));

    const futureIn = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const futureOut = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const res = await fetch(`${srv.baseUrl}/api/bookings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_ok"),
      },
      body: JSON.stringify({
        roomType: "Deluxe",
        guestName: "Valid Guest",
        guestPhone: "9876543210",
        checkIn: futureIn,
        checkOut: futureOut,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(body._id, "booking_new_1");
  });

  await t.test("createOrder rejects an expired unpaid pending booking and marks it cancelled", async (st) => {
    let saved = false;
    const expiredBooking = {
      _id: "booking_expired_1",
      userId: "user_1",
      status: "pending",
      paymentStatus: "pending",
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
      roomId: { _id: "room_1", price: 2000 },
      save: async () => {
        saved = true;
      },
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => expiredBooking,
    }));

    const res = await fetch(`${srv.baseUrl}/api/payments/create-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_1"),
      },
      body: JSON.stringify({ bookingId: "booking_expired_1" }),
    });

    const body = await res.json();
    assert.equal(res.status, 400);
    assert.match(body.error, /expired/i);
    assert.equal(saved, true);
    assert.equal(expiredBooking.status, "cancelled");
  });

  await t.test("verifyPayment auto-refunds when hold expired and room was booked by someone else", async (st) => {
    let refundCalledWith = null;
    mockRefundImpl = async (paymentId, opts) => {
      refundCalledWith = { paymentId, opts };
      return { id: "rfnd_late_1", status: "processed", amount: 400000 };
    };

    const lateBooking = {
      _id: "booking_late_1",
      userId: "user_1",
      status: "pending",
      paymentStatus: "pending",
      razorpayOrderId: "order_late_1",
      createdAt: new Date(Date.now() - 25 * 60 * 1000),
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-12T00:00:00.000Z"), // 2 nights * 2000 = 4000 INR
      roomId: { _id: "room_taken_1", price: 2000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => lateBooking,
    }));
    // Room is now taken by another booking
    st.mock.method(Booking, "find", () => ({
      select: async () => [{ roomId: "room_taken_1" }],
    }));

    const paymentId = "pay_late_1";
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${lateBooking.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_late_1",
        razorpay_order_id: lateBooking.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.success, false);
    assert.equal(body.refunded, true);
    assert.equal(body.refundStatus, "processed");
    assert.equal(body.razorpayRefundId, "rfnd_late_1");
    assert.match(body.error, /automatically refunded/i);
    assert.equal(refundCalledWith.paymentId, paymentId);
    assert.equal(refundCalledWith.opts.amount, 400000);
    assert.equal(lateBooking.status, "cancelled");
    assert.equal(lateBooking.refundStatus, "processed");
    assert.equal(lateBooking.refundAmount, 4000);
  });

  await t.test("verifyPayment auto-refunds when payment arrives for an already cancelled booking", async (st) => {
    let refundCalledWith = null;
    mockRefundImpl = async (paymentId, opts) => {
      refundCalledWith = { paymentId, opts };
      return { id: "rfnd_cancelled_1", status: "pending", amount: 300000 };
    };

    const cancelledBooking = {
      _id: "booking_cancelled_1",
      userId: "user_1",
      status: "cancelled",
      paymentStatus: "pending",
      razorpayOrderId: "order_cancelled_1",
      createdAt: new Date(),
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-11T00:00:00.000Z"), // 1 night * 3000 = 3000 INR
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => cancelledBooking,
    }));

    const paymentId = "pay_cancelled_1";
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${cancelledBooking.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_cancelled_1",
        razorpay_order_id: cancelledBooking.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.success, false);
    assert.equal(body.refunded, true);
    assert.equal(body.refundStatus, "pending");
    assert.equal(body.razorpayRefundId, "rfnd_cancelled_1");
    assert.match(body.error, /already cancelled/i);
    assert.match(body.error, /automatically refunded/i);
    assert.equal(refundCalledWith.paymentId, paymentId);
    assert.equal(refundCalledWith.opts.amount, 300000);
    assert.equal(cancelledBooking.refundStatus, "pending");
    assert.equal(cancelledBooking.razorpayRefundId, "rfnd_cancelled_1");
  });

  await t.test("verifyPayment records refundStatus 'failed' if auto-refund API fails", async (st) => {
    mockRefundImpl = async () => {
      throw new Error("Razorpay refund gateway timeout");
    };

    const cancelledBooking = {
      _id: "booking_cancelled_fail",
      userId: "user_1",
      status: "cancelled",
      paymentStatus: "pending",
      razorpayOrderId: "order_cancelled_fail",
      createdAt: new Date(),
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-11T00:00:00.000Z"),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => cancelledBooking,
    }));

    const paymentId = "pay_cancelled_fail";
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${cancelledBooking.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_cancelled_fail",
        razorpay_order_id: cancelledBooking.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.success, false);
    assert.equal(body.refunded, false);
    assert.equal(body.refundStatus, "failed");
    assert.match(body.error, /automatic refund failed/i);
    assert.equal(cancelledBooking.refundStatus, "failed");
  });

  await t.test("customer cannot cancel a paid booking on or after check-in date (Asia/Kolkata)", async (st) => {
    let refundCalled = false;
    mockRefundImpl = async () => {
      refundCalled = true;
      return { id: "rfnd_should_not_run", status: "processed" };
    };

    const todayIST = getISTDateString(new Date());
    const paidTodayBooking = {
      _id: "booking_checkin_today",
      userId: "cust_1",
      status: "confirmed",
      paymentStatus: "paid",
      refundStatus: "none",
      checkIn: new Date(`${todayIST}T00:00:00.000Z`),
      checkOut: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => paidTodayBooking,
    }));

    const res = await fetch(`${srv.baseUrl}/api/bookings/booking_checkin_today`, {
      method: "DELETE",
      headers: makeAuthHeader("cust_1", "user"),
    });

    const body = await res.json();
    assert.equal(res.status, 400);
    assert.match(body.error, /on or after the check-in date/i);
    assert.equal(refundCalled, false);
    assert.equal(paidTodayBooking.status, "confirmed");
  });

  await t.test("admin can cancel a paid booking on or after check-in date", async (st) => {
    let refundCalled = false;
    mockRefundImpl = async () => {
      refundCalled = true;
      return { id: "rfnd_admin_1", status: "processed", amount: 300000 };
    };

    const todayIST = getISTDateString(new Date());
    const paidTodayBooking = {
      _id: "booking_admin_cancel",
      userId: "cust_1",
      status: "confirmed",
      paymentStatus: "paid",
      refundStatus: "none",
      razorpayPaymentId: "pay_admin_1",
      amountPaid: 3000,
      checkIn: new Date(`${todayIST}T00:00:00.000Z`),
      checkOut: new Date(Date.now() + 1 * 24 * 60 * 60 * 1000),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", (id) => {
      if (id === "booking_admin_cancel") {
        return {
          populate: () => ({
            populate: async () => paidTodayBooking,
          }),
        };
      }
      return { populate: async () => paidTodayBooking };
    });

    // First findById uses .populate("roomId") only; return different shape on first vs second call
    let callCount = 0;
    st.mock.method(Booking, "findById", () => {
      callCount += 1;
      if (callCount === 1) {
        return { populate: async () => paidTodayBooking };
      }
      return {
        populate: () => ({
          populate: async () => paidTodayBooking,
        }),
      };
    });

    const res = await fetch(`${srv.baseUrl}/api/bookings/booking_admin_cancel`, {
      method: "DELETE",
      headers: makeAuthHeader("admin_1", "admin"),
    });

    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(refundCalled, true);
    assert.equal(paidTodayBooking.status, "cancelled");
  });

  await t.test("customer can still cancel an unpaid pending booking on check-in date", async (st) => {
    const todayIST = getISTDateString(new Date());
    const unpaidTodayBooking = {
      _id: "booking_unpaid_today",
      userId: "cust_1",
      status: "pending",
      paymentStatus: "pending",
      refundStatus: "none",
      checkIn: new Date(`${todayIST}T00:00:00.000Z`),
      checkOut: new Date(Date.now() + 1 * 24 * 60 * 60 * 1000),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    let callCount = 0;
    st.mock.method(Booking, "findById", () => {
      callCount += 1;
      if (callCount === 1) {
        return { populate: async () => unpaidTodayBooking };
      }
      return {
        populate: () => ({
          populate: async () => unpaidTodayBooking,
        }),
      };
    });

    const res = await fetch(`${srv.baseUrl}/api/bookings/booking_unpaid_today`, {
      method: "DELETE",
      headers: makeAuthHeader("cust_1", "user"),
    });

    assert.equal(res.status, 200);
    assert.equal(unpaidTodayBooking.status, "cancelled");
  });

  for (const guardCase of [
    {
      label: "already has razorpayRefundId",
      razorpayRefundId: "rfnd_existing_123",
      refundStatus: "failed",
    },
    {
      label: "refundStatus is pending",
      razorpayRefundId: undefined,
      refundStatus: "pending",
    },
    {
      label: "refundStatus is processing",
      razorpayRefundId: undefined,
      refundStatus: "processing",
    },
    {
      label: "refundStatus is processed",
      razorpayRefundId: undefined,
      refundStatus: "processed",
    },
  ]) {
    await t.test(`verifyPayment never double-refunds or changes refundStatus when cancelled booking ${guardCase.label}`, async (st) => {
      let refundCalled = false;
      let saved = false;
      mockRefundImpl = async () => {
        refundCalled = true;
        return { id: "rfnd_duplicate_should_not_happen", status: "processed" };
      };

      const booking = {
        _id: "booking_guard_case",
        userId: "user_1",
        status: "cancelled",
        paymentStatus: "paid",
        razorpayOrderId: "order_guard_1",
        razorpayRefundId: guardCase.razorpayRefundId,
        refundStatus: guardCase.refundStatus,
        checkIn: new Date("2026-12-10T00:00:00.000Z"),
        checkOut: new Date("2026-12-11T00:00:00.000Z"),
        roomId: { _id: "room_1", price: 3000 },
        save: async () => {
          saved = true;
        },
      };

      st.mock.method(Booking, "findById", () => ({
        populate: async () => booking,
      }));

      const paymentId = "pay_guard_1";
      const signature = crypto
        .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
        .update(`${booking.razorpayOrderId}|${paymentId}`)
        .digest("hex");

      const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...makeAuthHeader("user_1"),
        },
        body: JSON.stringify({
          bookingId: "booking_guard_case",
          razorpay_order_id: booking.razorpayOrderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
        }),
      });

      const body = await res.json();
      assert.equal(res.status, 409);
      assert.equal(refundCalled, false, "razorpay.payments.refund must not be called");
      assert.equal(saved, false, "booking must not be modified");
      assert.equal(booking.refundStatus, guardCase.refundStatus);
      assert.equal(body.refundStatus, guardCase.refundStatus);
    });
  }
});
