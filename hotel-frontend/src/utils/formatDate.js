export const getTodayISTString = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

export const getTomorrowISTString = (date = new Date()) =>
  getTodayISTString(new Date(date.getTime() + 24 * 60 * 60 * 1000));

export const isPaidBookingOnOrAfterCheckIn = (booking, now = new Date()) => {
  if (!booking || booking.paymentStatus !== 'paid' || !booking.checkIn) return false;
  const todayIST = getTodayISTString(now);
  const d = new Date(booking.checkIn);
  if (isNaN(d.getTime())) return false;
  const checkInStr =
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0
      ? d.toISOString().slice(0, 10)
      : getTodayISTString(d);
  return todayIST >= checkInStr;
};

export const formatDateTime = (dateStr) => {
  if (!dateStr) return 'N/A';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return 'N/A';

  const datePart = d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const timePart = d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  return `${datePart} • ${timePart}`;
};

export const formatDateOnly = (dateStr) => {
  if (!dateStr) return 'N/A';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export const formatDate = formatDateOnly;
