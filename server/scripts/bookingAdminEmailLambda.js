/**
 * Optional standalone AWS Lambda handler for DynamoDB Streams (INSERT on `bookings`).
 *
 * Wiring this to the DynamoDB Stream of the `bookings` table guarantees every new
 * booking created by the Customer App emails jeevith@blinklean.com & sunil@blinklean.com
 * instantly (even when no Admin Panel browser tab is open).
 *
 * Env vars:
 *   AWS_REGION               (default: ap-south-1)
 *   ADMIN_NOTIFICATION_EMAIL (default: jeevith@blinklean.com,sunil@blinklean.com)
 *   SES_FROM_EMAIL           (default: jeevith@blinklean.com)
 *   ADMIN_PANEL_URL          (optional, e.g. https://admin.blinklean.com)
 */
const { unmarshall } = require('@aws-sdk/util-dynamodb');
const { sendBookingAdminEmail } = require('../utils/emailService');

exports.handler = async (event) => {
  const records = event?.Records || [];
  const results = [];

  for (const record of records) {
    if (record.eventName !== 'INSERT') continue;
    const newImage = record.dynamodb?.NewImage;
    if (!newImage) continue;

    const booking = unmarshall(newImage);
    // Skip empty/skeleton GPS rows
    const hasIdentity = Boolean(
      (booking.customerName && String(booking.customerName).trim()) ||
      (booking.customerPhone && String(booking.customerPhone).trim()) ||
      (booking.serviceName && String(booking.serviceName).trim())
    );
    if (!hasIdentity) continue;

    const result = await sendBookingAdminEmail(booking, { force: false });
    results.push({ bookingId: booking.bookingId || booking.id, ...result });
  }

  return { statusCode: 200, processed: results.length, results };
};
