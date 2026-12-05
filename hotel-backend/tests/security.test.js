const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");

// Configure deterministic test secrets before loading app routes/controllers
process.env.JWT_SECRET = "test_jwt_secret_for_unit_tests_only";
process.env.RAZORPAY_KEY_ID = "rzp_test_unit_mock_key";
process.env.RAZORPAY_KEY_SECRET = "test_razorpay_secret_for_unit_tests";

// Stub Razorpay SDK in Node's module cache before loading paymentController
let mockOrderCreateImpl = async () => ({ id: "order_mock_default", amount: 0, currency: "INR" });
const razorpayModulePath = require.resolve("razorpay");
require.cache[razorpayModulePath] = {
  id: razorpayModulePath,
  filename: razorpayModulePath,
  loaded: true,
  exports: function MockRazorpay() {
    return {
      orders: {
        create: (options) => mockOrderCreateImpl(options),
      },
    };
  },
};

const User = require("../models/User");
const Booking = require("../models/Booking");
const authRoutes = require("../routes/authRoutes");
const paymentRoutes = require("../routes/paymentRoutes");

/**
 * Helper to start an isolated Express test server with auth and payment routes.
 */
async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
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

test("Security fixes (no real DB or Razorpay account required)", async (t) => {
  const srv = await startTestServer();
  t.after(async () => {
    await srv.close();
  });

  await t.test("signup always creates role 'user' and ignores client-supplied role 'admin'", async (st) => {
    let createdPayload = null;

    st.mock.method(User, "findOne", async () => null);
    st.mock.method(User, "create", async (data) => {
      createdPayload = data;
      return {
        _id: "user_123",
        name: data.name,
        email: data.email,
        phoneNumber: data.phoneNumber,
        phoneVerified: false,
        emailVerified: false,
        role: data.role,
      };
    });

    const res = await fetch(`${srv.baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Attacker",
        email: "attacker@example.com",
        password: "Password123!",
        phoneNumber: "+91 9999999999",
        role: "admin",
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 201);
    assert.ok(createdPayload, "User.create should have been called");
    assert.equal(createdPayload.role, "user");
    assert.equal(body.user.role, "user");

    const decoded = jwt.verify(body.token, process.env.JWT_SECRET);
    assert.equal(decoded.role, "user");
  });

  await t.test("createOrder ignores client amount and calculates total from booking nights and room price", async (st) => {
    let razorpayOrderOptions = null;
    let savedBooking = false;

    const fakeBooking = {
      _id: "booking_101",
      userId: "owner_user_1",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-13T00:00:00.000Z"), // 3 nights
      roomId: { _id: "room_1", price: 2500 }, // 3 * 2500 = 7500 INR = 750000 paise
      razorpayOrderId: null,
      save: async () => {
        savedBooking = true;
      },
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => fakeBooking,
    }));

    mockOrderCreateImpl = async (options) => {
      razorpayOrderOptions = options;
      return { id: "order_server_calc_1", amount: options.amount, currency: options.currency };
    };

    const res = await fetch(`${srv.baseUrl}/api/payments/create-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("owner_user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_101",
        amount: 1, // Attempted price tampering (1 INR)
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(razorpayOrderOptions.amount, 750000);
    assert.equal(body.amountINR, 7500);
    assert.equal(fakeBooking.razorpayOrderId, "order_server_calc_1");
    assert.equal(savedBooking, true);
  });

  await t.test("another user cannot create a payment order for someone else's booking", async (st) => {
    let razorpayCalled = false;

    const fakeBooking = {
      _id: "booking_202",
      userId: "owner_user_1",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-11T00:00:00.000Z"),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {},
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => fakeBooking,
    }));

    mockOrderCreateImpl = async () => {
      razorpayCalled = true;
      return { id: "order_should_not_exist" };
    };

    const res = await fetch(`${srv.baseUrl}/api/payments/create-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("other_user_2"),
      },
      body: JSON.stringify({ bookingId: "booking_202" }),
    });

    const body = await res.json();
    assert.equal(res.status, 403);
    assert.match(body.error, /not authorized/i);
    assert.equal(razorpayCalled, false);
  });

  await t.test("another user cannot verify payment for someone else's booking", async (st) => {
    let savedBooking = false;

    const fakeBooking = {
      _id: "booking_303",
      userId: "owner_user_1",
      razorpayOrderId: "order_valid_303",
      paymentStatus: "pending",
      status: "pending",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-12T00:00:00.000Z"),
      roomId: { _id: "room_1", price: 3000 },
      save: async () => {
        savedBooking = true;
      },
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => fakeBooking,
    }));

    const paymentId = "pay_test_303";
    const signature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${fakeBooking.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("other_user_2"),
      },
      body: JSON.stringify({
        bookingId: "booking_303",
        razorpay_order_id: fakeBooking.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 403);
    assert.match(body.error, /not authorized/i);
    assert.equal(savedBooking, false);
    assert.equal(fakeBooking.paymentStatus, "pending");
    assert.equal(fakeBooking.status, "pending");
  });

  await t.test("verifyPayment rejects a mismatched Razorpay order ID even with a valid signature for that wrong order", async (st) => {
    let savedBooking = false;

    const fakeBooking = {
      _id: "booking_404",
      userId: "owner_user_1",
      razorpayOrderId: "order_expected_404",
      paymentStatus: "pending",
      status: "pending",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-12T00:00:00.000Z"),
      roomId: { _id: "room_1", price: 2000 },
      save: async () => {
        savedBooking = true;
      },
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => fakeBooking,
    }));

    const mismatchedOrderId = "order_cheaper_other_order";
    const paymentId = "pay_test_404";
    const signatureForWrongOrder = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${mismatchedOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("owner_user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_404",
        razorpay_order_id: mismatchedOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signatureForWrongOrder,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.success, false);
    assert.match(body.error, /does not match/i);
    assert.equal(savedBooking, false);
    assert.equal(fakeBooking.paymentStatus, "pending");
    assert.equal(fakeBooking.status, "pending");
  });

  await t.test("verifyPayment succeeds for owner with matching order ID and valid signature, ignoring client amount", async (st) => {
    let savedBooking = false;

    const fakeBooking = {
      _id: "booking_505",
      userId: "owner_user_1",
      razorpayOrderId: "order_expected_505",
      paymentStatus: "pending",
      status: "pending",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-12T00:00:00.000Z"), // 2 nights
      roomId: { _id: "room_1", price: 2000 }, // 2 * 2000 = 4000
      amountPaid: undefined,
      save: async () => {
        savedBooking = true;
      },
    };

    st.mock.method(Booking, "findById", () => ({
      populate: async () => fakeBooking,
    }));

    const paymentId = "pay_test_505";
    const validSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${fakeBooking.razorpayOrderId}|${paymentId}`)
      .digest("hex");

    const res = await fetch(`${srv.baseUrl}/api/payments/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...makeAuthHeader("owner_user_1"),
      },
      body: JSON.stringify({
        bookingId: "booking_505",
        razorpay_order_id: fakeBooking.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSignature,
        amount: 1,
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(savedBooking, true);
    assert.equal(fakeBooking.paymentStatus, "paid");
    assert.equal(fakeBooking.status, "confirmed");
    assert.equal(fakeBooking.amountPaid, 4000);
  });
});
