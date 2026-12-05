# BookInn User Help Guide

Welcome to BookInn, a hotel room booking web app. Below is how every customer feature in BookInn works.

## 1. Account: Sign Up, Log In, and Role Rules
- **Sign Up:** Go to the **Sign Up** page (`/signup`). Enter your Full Name, Email Address, Mobile Number (choose your country code and enter your phone number), and Password (at least 6 characters). All new signups create regular customer accounts.
- **Log In:** Go to the **Log In** page (`/login`) and sign in with your registered email and password.
- **Forgot Password:** BookInn does not currently have an automated self-service "Forgot Password" or email reset option. If you are logged in, you can change your password on your Profile page.

## 2. Searching and Filtering Rooms
- Open the home/search page (`/`). Rooms are shown by room category, along with nightly price in INR (`₹`), guest capacity, photos, and room count. Admins can add, edit, or delete room categories at any time, so always check the live listings or ask the assistant to search for current room types.
- To check live availability for your stay:
  1. Select a **Check-In Date** and **Check-Out Date**.
  2. Click **Check Availability**.
  3. You can also filter results by **Room Type**, **Min/Max Price**, and **Minimum Guest Capacity**.
- **Date rules:**
  - Check-in cannot be in the past (based on India Standard Time, `Asia/Kolkata`). Same-day check-in for today is allowed.
  - Check-out must be after check-in (at least 1 night).
  - Same-day turnover is allowed (one guest checking out in the morning and another checking in on the same day).

## 3. Booking a Room and the 15-Minute Unpaid Hold
- You must be logged in as a customer to book a room. (Admin accounts manage rooms and bookings rather than making guest bookings.)
- **Booking through the search page:** Click **Book** (or **Select Dates & Book**) on an available room card, enter the **Guest Full Name** and **Guest Phone Number**, and click **Proceed to Pay with Razorpay**.
- **Booking through this chat assistant:** Give the assistant your room type, check-in date, check-out date, guest full name, and guest phone number. The assistant prepares a **Booking Draft** card showing the server-calculated total price. Nothing is booked or charged until you click **Confirm** on that card. Clicking **Confirm** creates the booking and opens Razorpay checkout.
- **15-minute hold rule:** When a booking is created, it starts in `pending` status and holds a room for **15 minutes** while you finish paying. If you do not pay within 15 minutes, the hold expires and the room becomes available to other guests.
- **Maximum unpaid holds:** Each customer can have at most **2 active unpaid booking holds** at the same time. Complete payment or cancel an unpaid booking before creating a new one.

## 4. Payment (Razorpay Test Mode)
- All payments on BookInn run in **Razorpay Test Mode** — **no real money is charged**.
- The payment amount is always calculated on the server as `number of nights × nightly room price` (minimum 1 night).
- If you dismiss the Razorpay popup or your payment fails within the 15-minute hold window:
  - Inside the booking popup right after an unsuccessful attempt, click **Retry Payment (Razorpay Test)** to try again.
  - Later, on **My Bookings** (`/bookings`) under the **Booked** tab, click **Pay Now** within the 15-minute hold window.
- Once your 15-minute hold expires, **Pay Now** is disabled and you must create a new booking.
- **Late or cancelled payments:** If BookInn receives payment confirmation after a booking was already cancelled, or after the 15-minute hold expired and another guest already booked the room, BookInn attempts an automatic refund through Razorpay and records the refund status. Automatic refunds can fail (for example, if the payment gateway call errors), and any booking marked **Refund Failed** needs manual follow-up.

## 5. Viewing Bookings, Cancellations, and Refunds
- To view your reservations: open **My Bookings** (`/bookings`) from the top navigation bar (or ask this assistant to show your active bookings).
  - The **Booked** tab shows active and pending reservations.
  - The **Cancelled** tab shows cancelled reservations and refund details (Order ID, Payment ID, Refund ID, and refund status). The chat assistant only loads your active and pending bookings, not cancelled ones.
- **Cancellation cut-off rule:** Customers **cannot cancel a paid booking on or after the check-in date** (`Asia/Kolkata`). Unpaid (`pending` / `failed`) bookings can still be cancelled before or on check-in. Admins can cancel any booking if needed.
- **Cancelling on My Bookings:**
  1. Go to **My Bookings** (`/bookings`) → **Booked** tab.
  2. Click **Cancel Reservation** on the booking you want to cancel.
  3. Review the details in the confirmation popup and click **Confirm Cancellation**.
- **Cancelling through this chat assistant:**
  - Ask the assistant to cancel one of your eligible bookings. If more than one booking matches, the assistant will list your bookings by number (`1`, `2`, `3`, ...) and ask which one you mean.
  - Once a single booking is selected, the assistant shows a **Cancellation Draft** card with the room type, dates, guest name, amount paid, and expected refund, along with **Confirm Cancellation** and **Keep Booking** buttons.
  - Nothing is cancelled or refunded until you click **Confirm Cancellation**. The assistant itself never cancels bookings or processes refunds.
  - Custom/partial refunds and refund retries are not supported.
- **What happens when you cancel:**
  - **Unpaid (`pending` / `failed`) bookings:** Cancelled immediately with no charge, and the room is released right away.
  - **Paid bookings (before check-in date):** Cancelled and an automatic full Razorpay refund is attempted to your original payment method. Refund status tracks as `Refund Pending`, `Refund Processing`, `Refund Processed`, or `Refund Failed`. A **Refund Failed** status requires manual follow-up.

## 6. Profile and Password Changes
- Click your profile menu in the top-right corner and select **Profile** (`/profile`).
- **Personal Information:** You can update your **Full Name** and click **Save Changes**. Email Address and Mobile Number are read-only on the Profile page.
- **Password & Security:** To change your password, enter your **Current Password**, **New Password** (minimum 6 characters), and **Confirm New Password**, then click **Change Password**.

## 7. What This Chat Assistant Cannot Do
- This assistant cannot cancel bookings or issue refunds on its own — it can only prepare a Cancellation Draft card for your explicit **Confirm Cancellation** click.
- This assistant cannot issue custom/partial refunds, retry failed refunds, edit your profile, change passwords, or perform any admin actions (such as adding, editing, or deleting rooms, uploading photos, or viewing other users' bookings).
- If you ask something not covered in this guide or by the room search / booking / cancellation draft tools, the assistant will tell you it does not have that information.
