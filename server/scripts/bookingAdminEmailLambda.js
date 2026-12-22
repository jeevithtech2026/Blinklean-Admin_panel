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

function hasBookingIdentity(booking) {
  return Boolean(
    (booking?.customerName && String(booking.customerName).trim()) ||
    (booking?.customerPhone && String(booking.customerPhone).trim()) ||
    (booking?.serviceName && String(booking.serviceName).trim())
  );
}

exports.handler = async (event) => {
  const records = event?.Records || [];
  const results = [];

  for (const record of records) {
    // Handle INSERT and also MODIFY (in case a booking is inserted minimal then enriched);
    // sendBookingAdminEmail atomically deduplicates per recipient in DynamoDB so duplicates never send.
    if (record.eventName !== 'INSERT' && record.eventName !== 'MODIFY') continue;
    const newImage = record.dynamodb?.NewImage;
    if (!newImage) continue;

    const booking = unmarshall(newImage);
    if (!hasBookingIdentity(booking)) continue;

    // Skip already-sent, sending, partial, or failed records to avoid self-triggering MODIFY loops
    // (EventBridge / retry handles failed & partial retries cleanly after cooldown).
    if (['sent', 'sending', 'partial', 'failed'].includes(booking.adminEmailStatus)) continue;

    // On MODIFY, only react when a previously empty/skeleton record gained booking identity
    if (record.eventName === 'MODIFY') {
      const oldImage = record.dynamodb?.OldImage ? unmarshall(record.dynamodb.OldImage) : null;
      if (oldImage && hasBookingIdentity(oldImage)) {
        continue;
      }
    }

    const result = await sendBookingAdminEmail(booking, { force: false });
    results.push({ bookingId: booking.bookingId || booking.id, eventName: record.eventName, ...result });
  }

  return { statusCode: 200, processed: results.length, results };
};
