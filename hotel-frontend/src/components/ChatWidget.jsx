import React, { useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  MessageSquare,
  X,
  Send,
  CheckCircle2,
  CreditCard,
  Loader2,
  AlertCircle,
  Calendar,
  User,
  Phone,
  Ban,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { sendChatMessage } from '../api/chat';
import { createBooking, cancelBooking } from '../api/bookings';
import { createRazorpayOrder, verifyRazorpayPayment } from '../api/payments';
import { formatPriceINR } from '../utils/formatCurrency';

const INITIAL_ASSISTANT_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hi! I am the BookInn assistant. Ask me about rooms, dates & budgets, your bookings, or how BookInn works.',
};

const ChatWidget = () => {
  const { isLoggedIn, isAdmin } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([INITIAL_ASSISTANT_MESSAGE]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [usageInfo, setUsageInfo] = useState(null);
  const [confirmingId, setConfirmingId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);

  const messagesEndRef = useRef(null);

  useEffect(() => {
    if (isOpen && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  // Reset chat state when user logs out
  useEffect(() => {
    if (!isLoggedIn) {
      setMessages([INITIAL_ASSISTANT_MESSAGE]);
      setUsageInfo(null);
      setError('');
    }
  }, [isLoggedIn]);

  const appendAssistantMessage = (content, extra = {}) => {
    setMessages((prev) => [
      ...prev,
      {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: 'assistant',
        content,
        ...extra,
      },
    ]);
  };

  const handleSend = async (e, overrideText = null) => {
    if (e) e.preventDefault();
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;

    if (text.length > 500) {
      setError('Please keep your message under 500 characters.');
      return;
    }

    setError('');
    if (overrideText === null) setInput('');

    // Send only plain user/assistant text history (never draft/tool objects)
    const historyPayload = messages
      .filter((m) => m.id !== 'welcome' && (m.role === 'user' || m.role === 'assistant'))
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg = {
      id: `user_${Date.now()}`,
      role: 'user',
      content: text,
    };

    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const data = await sendChatMessage({ message: text, history: historyPayload });
      if (data.usage) {
        setUsageInfo(data.usage);
      }
      appendAssistantMessage(data.reply, {
        bookingDraft: data.bookingDraft || null,
        draftStatus: data.bookingDraft ? 'pending' : null,
        cancellationDraft: data.cancellationDraft || null,
        cancelDraftStatus: data.cancellationDraft ? 'pending' : null,
        cancelDraftClicked: false,
      });
    } catch (err) {
      const errMsg =
        err.response?.data?.error ||
        'The chat assistant is temporarily unavailable. You can still browse rooms and book directly on BookInn.';
      setError(errMsg);
    } finally {
      setSending(false);
    }
  };

  const handleCancelDraft = (msgId) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, draftStatus: 'cancelled' } : m))
    );
    appendAssistantMessage('Booking draft cancelled. Nothing was booked or charged.');
  };

  const handleKeepBooking = (msgId) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, cancelDraftStatus: 'kept', cancelDraftClicked: true } : m
      )
    );
    appendAssistantMessage('Keeping your booking. Nothing was cancelled.');
  };

  const handleConfirmCancellation = async (msgId, draft) => {
    if (!draft?.bookingId || cancellingId) return;
    setError('');
    setCancellingId(msgId);

    // Disable button permanently after one click
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, cancelDraftClicked: true } : m))
    );

    try {
      const res = await cancelBooking(draft.bookingId);
      const updatedBooking = res.booking || {};
      const refundStatus = (updatedBooking.refundStatus || 'none').toLowerCase();
      const refundAmount =
        updatedBooking.refundAmount !== undefined
          ? updatedBooking.refundAmount
          : draft.expectedRefundINR;
      const refundId = updatedBooking.razorpayRefundId;

      if (res.refundError || refundStatus === 'failed') {
        const failReason = res.refundError || 'Razorpay refund call failed';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, cancelDraftStatus: 'refund_failed' } : m
          )
        );
        appendAssistantMessage(
          `Booking cancelled, but automatic refund failed (${failReason}). Refund status is recorded as "failed" and requires manual follow-up.`
        );
      } else if (refundStatus === 'processed') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, cancelDraftStatus: 'refund_processed' } : m
          )
        );
        appendAssistantMessage(
          `Booking cancelled and refund of ${formatPriceINR(refundAmount)} was processed${
            refundId ? ` (Refund ID: ${refundId})` : ''
          }.`
        );
      } else if (refundStatus === 'pending' || refundStatus === 'processing') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, cancelDraftStatus: `refund_${refundStatus}` } : m
          )
        );
        appendAssistantMessage(
          `Booking cancelled. A refund of ${formatPriceINR(
            refundAmount
          )} has been initiated with status "${refundStatus}" (not yet completed — check My Bookings → Cancelled tab for updates).`
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId ? { ...m, cancelDraftStatus: 'cancelled_unpaid' } : m
          )
        );
        appendAssistantMessage(
          'Unpaid booking cancelled and the room has been released. No payment was charged, so no refund is needed.'
        );
      }
    } catch (err) {
      const errMsg =
        err.response?.data?.error || err.message || 'Could not cancel this booking.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId ? { ...m, cancelDraftStatus: 'failed' } : m
        )
      );
      setError(errMsg);
    } finally {
      setCancellingId(null);
    }
  };

  const handleConfirmDraft = async (msgId, draft) => {
    if (!draft || confirmingId) return;
    setError('');
    setConfirmingId(msgId);

    try {
      // 1. Create pending booking using the existing booking endpoint
      const newBooking = await createBooking({
        roomType: draft.roomType,
        guestName: draft.guestName,
        guestPhone: draft.guestPhone,
        checkIn: draft.checkIn,
        checkOut: draft.checkOut,
      });

      // 2. Create Razorpay order on server (server calculates exact amount)
      const orderData = await createRazorpayOrder({ bookingId: newBooking._id });
      if (!orderData || !orderData.order) {
        throw new Error('Could not generate Razorpay payment order.');
      }

      if (!window.Razorpay) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, draftStatus: 'created_unpaid' } : m))
        );
        appendAssistantMessage(
          'Your reservation hold (15 minutes) was created, but Razorpay checkout is not loaded. Refresh and click "Pay Now" on My Bookings within 15 minutes.'
        );
        setConfirmingId(null);
        return;
      }

      const { order, keyId } = orderData;

      const options = {
        key: keyId || import.meta.env.VITE_RAZORPAY_KEY_ID,
        amount: order.amount,
        currency: order.currency || 'INR',
        name: 'BookInn Hotels',
        description: `Payment for ${draft.roomType} Room Stay (TEST MODE)`,
        order_id: order.id,
        prefill: {
          name: draft.guestName,
          contact: draft.guestPhone,
        },
        theme: { color: '#6366f1' },
        handler: async function (response) {
          try {
            const verifyRes = await verifyRazorpayPayment({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              bookingId: newBooking._id,
            });

            if (verifyRes.success) {
              setMessages((prev) =>
                prev.map((m) => (m.id === msgId ? { ...m, draftStatus: 'confirmed' } : m))
              );
              appendAssistantMessage(
                `Payment verified and your ${draft.roomType} Room reservation is confirmed! View it anytime under My Bookings.`
              );
            } else {
              setError('Payment verification failed.');
            }
          } catch (verifyErr) {
            setError(
              verifyErr.response?.data?.error ||
                'Payment verification failed on the server.'
            );
          } finally {
            setConfirmingId(null);
          }
        },
        modal: {
          ondismiss: function () {
            setMessages((prev) =>
              prev.map((m) => (m.id === msgId ? { ...m, draftStatus: 'created_unpaid' } : m))
            );
            appendAssistantMessage(
              'Checkout was closed before payment. Your room is held for 15 minutes as Payment Pending — you can complete payment using "Pay Now" on My Bookings.'
            );
            setConfirmingId(null);
          },
        },
      };

      const razorpayInstance = new window.Razorpay(options);
      razorpayInstance.on('payment.failed', function (response) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, draftStatus: 'created_unpaid' } : m))
        );
        setError(`Payment failed: ${response.error?.description || 'Transaction failed'}`);
        setConfirmingId(null);
      });
      razorpayInstance.open();
    } catch (err) {
      setError(
        err.response?.data?.error || err.message || 'Could not start booking confirmation.'
      );
      setConfirmingId(null);
    }
  };

  return (
    <>
      {/* Floating Toggle Button */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label={isOpen ? 'Close BookInn assistant' : 'Open BookInn assistant'}
        style={{
          position: 'fixed',
          bottom: '20px',
          right: '20px',
          zIndex: 900,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '0.5rem',
          padding: '0.75rem 1.1rem',
          borderRadius: '9999px',
          border: 'none',
          background: '#4f46e5',
          color: '#ffffff',
          fontWeight: 600,
          fontSize: '0.9rem',
          cursor: 'pointer',
          boxShadow: '0 10px 25px rgba(79, 70, 229, 0.35)',
        }}
      >
        {isOpen ? <X size={18} /> : <MessageSquare size={18} />}
        <span>{isOpen ? 'Close Chat' : 'BookInn Help'}</span>
      </button>

      {/* Chat Drawer */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="BookInn Assistant"
          style={{
            position: 'fixed',
            bottom: '76px',
            right: '20px',
            width: 'min(390px, calc(100vw - 28px))',
            height: 'min(540px, calc(100vh - 110px))',
            zIndex: 900,
            background: '#ffffff',
            borderRadius: '14px',
            border: '1px solid #e2e8f0',
            boxShadow: '0 20px 45px rgba(15, 23, 42, 0.2)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Header */}
          <div
            style={{
              background: '#1a2b3c',
              color: '#ffffff',
              padding: '0.85rem 1rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.98rem' }}>BookInn Assistant</div>
              <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.75)' }}>
                {usageInfo
                  ? `${usageInfo.userRemaining}/${usageInfo.userLimit} messages left today`
                  : 'Rooms, bookings & app help'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close chat"
              style={{
                background: 'none',
                border: 'none',
                color: '#ffffff',
                cursor: 'pointer',
                padding: '4px',
              }}
            >
              <X size={18} />
            </button>
          </div>

          {!isLoggedIn ? (
            <div
              style={{
                flex: 1,
                padding: '1.5rem',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                textAlign: 'center',
                gap: '0.75rem',
                color: '#475569',
              }}
            >
              <MessageSquare size={32} color="#4f46e5" />
              <p style={{ margin: 0, fontSize: '0.92rem', lineHeight: 1.5 }}>
                Please log in to chat with the BookInn assistant, search availability, view your bookings, or start a booking draft.
              </p>
              <Link
                to="/login"
                onClick={() => setIsOpen(false)}
                className="btn-submit"
                style={{
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '0.55rem 1.25rem',
                  width: 'auto',
                }}
              >
                Log In to Chat
              </Link>
            </div>
          ) : (
            <>
              {/* Message List */}
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '0.9rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.75rem',
                  background: '#f8fafc',
                }}
              >
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start',
                    }}
                  >
                    <div
                      style={{
                        maxWidth: '88%',
                        padding: '0.6rem 0.85rem',
                        borderRadius: '12px',
                        fontSize: '0.88rem',
                        lineHeight: 1.45,
                        whiteSpace: 'pre-wrap',
                        background: msg.role === 'user' ? '#4f46e5' : '#ffffff',
                        color: msg.role === 'user' ? '#ffffff' : '#1e293b',
                        border: msg.role === 'user' ? 'none' : '1px solid #e2e8f0',
                      }}
                    >
                      {msg.content}
                    </div>

                    {/* Explicit Booking Draft Confirmation Card */}
                    {msg.bookingDraft && (
                      <div
                        style={{
                          marginTop: '0.5rem',
                          width: '92%',
                          background: '#ffffff',
                          border: '1px solid #c7d2fe',
                          borderRadius: '10px',
                          padding: '0.8rem',
                          boxShadow: '0 2px 8px rgba(79, 70, 229, 0.08)',
                          fontSize: '0.83rem',
                          color: '#334155',
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 700,
                            color: '#312e81',
                            marginBottom: '0.45rem',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span>Booking Draft (Not Confirmed Yet)</span>
                          <span style={{ color: '#4f46e5' }}>
                            {formatPriceINR(msg.bookingDraft.totalPriceINR)}
                          </span>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          <div>
                            <strong>Room:</strong> {msg.bookingDraft.roomType} ({msg.bookingDraft.nights}{' '}
                            {msg.bookingDraft.nights === 1 ? 'night' : 'nights'} ×{' '}
                            {formatPriceINR(msg.bookingDraft.pricePerNightINR)})
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <Calendar size={13} />
                            <span>
                              {msg.bookingDraft.checkIn} → {msg.bookingDraft.checkOut}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <User size={13} />
                            <span>{msg.bookingDraft.guestName}</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <Phone size={13} />
                            <span>{msg.bookingDraft.guestPhone}</span>
                          </div>
                        </div>

                        {msg.draftStatus === 'pending' && (
                          isAdmin ? (
                            <div style={{ marginTop: '0.6rem', color: '#64748b', fontSize: '0.78rem' }}>
                              Admin accounts cannot place customer bookings. Log in as a customer account to confirm.
                            </div>
                          ) : (
                            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.65rem' }}>
                              <button
                                type="button"
                                onClick={() => handleConfirmDraft(msg.id, msg.bookingDraft)}
                                disabled={confirmingId === msg.id}
                                style={{
                                  flex: 1,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '0.35rem',
                                  padding: '0.45rem 0.7rem',
                                  borderRadius: '6px',
                                  border: 'none',
                                  background: '#4f46e5',
                                  color: '#ffffff',
                                  fontWeight: 600,
                                  fontSize: '0.82rem',
                                  cursor: confirmingId === msg.id ? 'not-allowed' : 'pointer',
                                }}
                              >
                                {confirmingId === msg.id ? (
                                  <>
                                    <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                                    <span>Processing...</span>
                                  </>
                                ) : (
                                  <>
                                    <CreditCard size={14} />
                                    <span>Confirm</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelDraft(msg.id)}
                                disabled={confirmingId === msg.id}
                                style={{
                                  padding: '0.45rem 0.7rem',
                                  borderRadius: '6px',
                                  border: '1px solid #cbd5e1',
                                  background: '#ffffff',
                                  color: '#475569',
                                  fontWeight: 600,
                                  fontSize: '0.82rem',
                                  cursor: confirmingId === msg.id ? 'not-allowed' : 'pointer',
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          )
                        )}

                        {msg.draftStatus === 'confirmed' && (
                          <div
                            style={{
                              marginTop: '0.55rem',
                              color: '#15803d',
                              fontWeight: 600,
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.3rem',
                            }}
                          >
                            <CheckCircle2 size={14} /> Confirmed & Paid
                          </div>
                        )}

                        {msg.draftStatus === 'cancelled' && (
                          <div style={{ marginTop: '0.55rem', color: '#64748b', fontWeight: 600 }}>
                            Draft Cancelled
                          </div>
                        )}

                        {msg.draftStatus === 'created_unpaid' && (
                          <div style={{ marginTop: '0.55rem', color: '#b45309', fontWeight: 600 }}>
                            Held for 15 minutes (Payment Pending on My Bookings)
                          </div>
                        )}
                      </div>
                    )}

                    {/* Explicit Cancellation Draft Confirmation Card */}
                    {msg.cancellationDraft && (
                      <div
                        style={{
                          marginTop: '0.5rem',
                          width: '92%',
                          background: '#ffffff',
                          border: '1px solid #fecaca',
                          borderRadius: '10px',
                          padding: '0.8rem',
                          boxShadow: '0 2px 8px rgba(220, 38, 38, 0.08)',
                          fontSize: '0.83rem',
                          color: '#334155',
                        }}
                      >
                        <div
                          style={{
                            fontWeight: 700,
                            color: '#991b1b',
                            marginBottom: '0.45rem',
                          }}
                        >
                          Cancellation Draft (Not Cancelled Yet)
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          <div>
                            <strong>Room Type:</strong> {msg.cancellationDraft.roomType} (
                            {msg.cancellationDraft.nights}{' '}
                            {msg.cancellationDraft.nights === 1 ? 'night' : 'nights'})
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <Calendar size={13} />
                            <span>
                              {msg.cancellationDraft.checkIn} → {msg.cancellationDraft.checkOut}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                            <User size={13} />
                            <span>{msg.cancellationDraft.guestName}</span>
                          </div>
                          <div>
                            <strong>Amount Paid:</strong>{' '}
                            {formatPriceINR(msg.cancellationDraft.amountPaidINR || 0)}
                          </div>
                          <div>
                            <strong>Expected Refund:</strong>{' '}
                            {formatPriceINR(msg.cancellationDraft.expectedRefundINR || 0)}
                          </div>
                        </div>

                        {msg.cancelDraftStatus === 'pending' && (
                          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.65rem' }}>
                            <button
                              type="button"
                              onClick={() => handleConfirmCancellation(msg.id, msg.cancellationDraft)}
                              disabled={cancellingId === msg.id || msg.cancelDraftClicked}
                              style={{
                                flex: 1,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.35rem',
                                padding: '0.45rem 0.7rem',
                                borderRadius: '6px',
                                border: 'none',
                                background: '#dc2626',
                                color: '#ffffff',
                                fontWeight: 600,
                                fontSize: '0.82rem',
                                cursor:
                                  cancellingId === msg.id || msg.cancelDraftClicked
                                    ? 'not-allowed'
                                    : 'pointer',
                                opacity:
                                  cancellingId === msg.id || msg.cancelDraftClicked ? 0.6 : 1,
                              }}
                            >
                              {cancellingId === msg.id ? (
                                <>
                                  <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                                  <span>Cancelling...</span>
                                </>
                              ) : (
                                <>
                                  <Ban size={14} />
                                  <span>Confirm Cancellation</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleKeepBooking(msg.id)}
                              disabled={cancellingId === msg.id || msg.cancelDraftClicked}
                              style={{
                                padding: '0.45rem 0.7rem',
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                background: '#ffffff',
                                color: '#475569',
                                fontWeight: 600,
                                fontSize: '0.82rem',
                                cursor:
                                  cancellingId === msg.id || msg.cancelDraftClicked
                                    ? 'not-allowed'
                                    : 'pointer',
                              }}
                            >
                              Keep Booking
                            </button>
                          </div>
                        )}

                        {msg.cancelDraftStatus === 'kept' && (
                          <div style={{ marginTop: '0.55rem', color: '#475569', fontWeight: 600 }}>
                            Booking Kept
                          </div>
                        )}
                        {msg.cancelDraftStatus === 'cancelled_unpaid' && (
                          <div style={{ marginTop: '0.55rem', color: '#15803d', fontWeight: 600 }}>
                            Cancelled (No Charge Made)
                          </div>
                        )}
                        {msg.cancelDraftStatus === 'refund_processed' && (
                          <div style={{ marginTop: '0.55rem', color: '#15803d', fontWeight: 600 }}>
                            Cancelled (Refund Processed)
                          </div>
                        )}
                        {(msg.cancelDraftStatus === 'refund_pending' ||
                          msg.cancelDraftStatus === 'refund_processing') && (
                          <div style={{ marginTop: '0.55rem', color: '#b45309', fontWeight: 600 }}>
                            Cancelled ({msg.cancelDraftStatus.replace('_', ' ').toUpperCase()})
                          </div>
                        )}
                        {msg.cancelDraftStatus === 'refund_failed' && (
                          <div style={{ marginTop: '0.55rem', color: '#dc2626', fontWeight: 600 }}>
                            Cancelled (Refund Failed — Manual Follow-Up Required)
                          </div>
                        )}
                        {msg.cancelDraftStatus === 'failed' && (
                          <div style={{ marginTop: '0.55rem', color: '#dc2626', fontWeight: 600 }}>
                            Cancellation Rejected
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {sending && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#64748b', fontSize: '0.82rem' }}>
                    <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                    <span>Thinking...</span>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {error && (
                <div
                  style={{
                    background: '#fef2f2',
                    borderTop: '1px solid #fecaca',
                    color: '#991b1b',
                    padding: '0.45rem 0.75rem',
                    fontSize: '0.78rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <AlertCircle size={14} style={{ flexShrink: 0 }} />
                  <span>{error}</span>
                </div>
              )}

              {/* Input Form */}
              <form
                onSubmit={(e) => handleSend(e)}
                style={{
                  display: 'flex',
                  gap: '0.45rem',
                  padding: '0.65rem',
                  borderTop: '1px solid #e2e8f0',
                  background: '#ffffff',
                }}
              >
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask about rooms, bookings, or help..."
                  maxLength={500}
                  disabled={sending}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '0.5rem 0.75rem',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.86rem',
                    outline: 'none',
                  }}
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim()}
                  aria-label="Send message"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 0.85rem',
                    borderRadius: '8px',
                    border: 'none',
                    background: '#4f46e5',
                    color: '#ffffff',
                    cursor: sending || !input.trim() ? 'not-allowed' : 'pointer',
                    opacity: sending || !input.trim() ? 0.6 : 1,
                  }}
                >
                  <Send size={16} />
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </>
  );
};

export default ChatWidget;
