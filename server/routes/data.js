const express = require('express');
const router = express.Router();
const { dynamoDB } = require('../config/dynamodb');
const { ScanCommand, GetCommand, QueryCommand, PutCommand, DeleteCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const {
  cognitoClient,
  COGNITO_USER_POOL_ID,
  CUSTOMER_COGNITO_USER_POOL_ID,
  PARTNER_COGNITO_USER_POOL_ID,
} = require('../config/cognito');
const { ListUsersCommand, AdminDeleteUserCommand } = require('@aws-sdk/client-cognito-identity-provider');
const { encrypt, decrypt } = require('../utils/encryption');
const {
  getAdminNotificationRecipients,
  getSenderEmail,
  isAutoEmailEnabled,
  isValidEmail,
  sendBookingAdminEmail,
  sendCustomerBookingConfirmationEmail,
  dispatchPendingNewBookingEmails,
  dispatchUnmatchedRazorpayPaymentAlerts,
} = require('../utils/emailService');

// ─── SHARED CACHE & PARALLEL SCAN HELPER ─────────────────────────────────────
const SCAN_CACHE_TTL_MS = 20 * 1000;
const scanCache = new Map();

function invalidateCache(...tableNames) {
  for (const name of tableNames) {
    scanCache.delete(name);
  }
}

async function scanAll(tableName, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const cached = scanCache.get(tableName);
    if (cached && Date.now() - cached.ts < SCAN_CACHE_TTL_MS) {
      return cached.items;
    }
  }

  const items = [];
  let exclusiveStartKey;
  do {
    const res = await dynamoDB.send(new ScanCommand({
      TableName: tableName,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    if (res.Items && res.Items.length > 0) {
      items.push(...res.Items);
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  scanCache.set(tableName, { ts: Date.now(), items });
  return items;
}

async function safeScanAll(tableName, opts) {
  try {
    return await scanAll(tableName, opts);
  } catch (err) {
    console.warn(`[DynamoDB] ${tableName} scan warning:`, err.message);
    return [];
  }
}

async function fetchCognitoUsersMap(poolId = CUSTOMER_COGNITO_USER_POOL_ID, { bypassCache = false } = {}) {
  const cacheKey = `__cognito_users__:${poolId}`;
  const cached = !bypassCache ? scanCache.get(cacheKey) : null;
  if (cached && Date.now() - cached.ts < 60 * 1000) {
    return cached.items;
  }

  const map = new Map();
  try {
    let paginationToken;
    let pages = 0;
    do {
      const cmd = new ListUsersCommand({
        UserPoolId: poolId,
        Limit: 60,
        ...(paginationToken ? { PaginationToken: paginationToken } : {}),
      });
      const res = await Promise.race([
        cognitoClient.send(cmd),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Cognito timeout')), 5000))
      ]);
      for (const u of (res.Users || [])) {
        const attrs = {};
        for (const a of (u.Attributes || [])) {
          attrs[a.Name] = a.Value;
        }
        const sub = attrs.sub || u.Username;
        if (sub) {
          map.set(sub, {
            userId: sub,
            username: u.Username,
            userStatus: u.UserStatus || '',
            enabled: u.Enabled !== false,
            name: attrs.name || attrs.given_name || '',
            email: attrs.email || '',
            phone: attrs.phone_number || '',
            emailVerified: attrs.email_verified === 'true',
            phoneVerified: attrs.phone_number_verified === 'true',
            createdAt: u.UserCreateDate ? new Date(u.UserCreateDate).toISOString() : null,
          });
        }
      }
      paginationToken = res.PaginationToken;
      pages += 1;
    } while (paginationToken && pages < 25);
  } catch (err) {
    console.warn(`[Cognito] ListUsers warning (${poolId}):`, err.message);
  }
  scanCache.set(cacheKey, { ts: Date.now(), items: map });
  return map;
}

const TEST_PHONE_SET = new Set([
  '9876543210', '9900112233', '9999999999', '1234567890',
  '9988776655', '9844001122', '9876543299',
  '9845111001', '9900111002', '9740111003', '9886111004',
  '9632111005', '9845111006', '9743111007', '9845111008',
]);

function isTestOrBotUser({ userId = '', name = '', email = '', phone = '' } = {}) {
  const uid = String(userId).trim();
  const nm = String(name).trim().toLowerCase();
  const em = String(email).trim().toLowerCase();
  const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);

  if (em.endsWith('@cloudtestlabaccounts.com') || /\.\d{5}@gmail\.com$/i.test(em)) return true;
  if (/^(test_|cust_demo|cust_user|playstore_|CUST-)/i.test(uid)) return true;
  if (/^(test\b|live test|live scrap test|live playstore|debug test|diag customer|customer app test)/i.test(nm)) return true;
  if (cleanPhone && TEST_PHONE_SET.has(cleanPhone)) return true;
  return false;
}

function parseTimestampMs(raw) {
  if (!raw) return 0;
  let s = String(raw).trim();
  // Naive ISO timestamps from Flutter app are recorded in IST (+05:30)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    s = `${s}+05:30`;
  }
  const parsed = new Date(s).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatIstDateOnly(raw) {
  const ts = parseTimestampMs(raw);
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function formatScheduledArrivalLabelIst(rawOrMs) {
  const ts = typeof rawOrMs === 'number' ? rawOrMs : parseTimestampMs(rawOrMs);
  if (!ts) return '';
  const d = new Date(ts);
  const day = d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  });
  const time = d
    .toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
    .toUpperCase();
  return `${day}, ${time}`;
}

function resolveArrivalFields(b = {}) {
  const rawReadable = (
    b.scheduledArrivalTime ||
    b.scheduled_arrival_time ||
    b.confirmedArrivalTime ||
    b.confirmed_arrival_time ||
    ''
  ).toString().trim();
  const rawIso = (
    b.scheduledArrivalAt ||
    b.scheduled_arrival_at ||
    b.confirmedArrivalAt ||
    b.confirmed_arrival_at ||
    ''
  ).toString().trim();
  const isoMs = rawIso ? parseTimestampMs(rawIso) : 0;
  const scheduledArrivalAt = isoMs ? new Date(isoMs).toISOString() : rawIso;
  const scheduledArrivalTime = rawReadable || (isoMs ? formatScheduledArrivalLabelIst(isoMs) : '');
  const arrivalUpdatedAt = (b.arrivalUpdatedAt || b.arrival_updated_at || '').toString().trim();
  const rawCount = b.arrivalUpdateCount ?? b.arrival_update_count;
  const arrivalUpdateCount =
    rawCount !== undefined && rawCount !== null && rawCount !== '' && !Number.isNaN(Number(rawCount))
      ? Number(rawCount)
      : (scheduledArrivalTime || scheduledArrivalAt ? 1 : 0);
  return {
    scheduledArrivalTime,
    scheduledArrivalAt,
    arrivalUpdatedAt,
    arrivalUpdateCount,
    isoMs,
  };
}

const ACTIVE_SCHEDULE_OVERLAP_STATUSES = new Set([
  'accepted', 'scheduled', 'enRoute', 'reached', 'arrived',
  'assessmentCompleted', 'inProgress', 'confirmed', 'assigned', 'open',
]);
const SCHEDULE_PROMOTABLE_STATUSES = new Set(['pending', 'accepted', 'confirmed', 'assigned', 'open']);

function computePartnerScheduleOverlaps(allBookings, targetBookingId, partnerId, candidateAtMs, windowMinutes = 60) {
  const safePartner = normalizePartnerId(partnerId);
  if (safePartner === 'UNASSIGNED' || !candidateAtMs) return [];
  const windowMs = windowMinutes * 60 * 1000;
  const warnings = [];
  for (const other of allBookings || []) {
    const otherId = other.bookingId || other.id || '';
    if (!otherId || otherId === targetBookingId) continue;
    if (normalizePartnerId(other.partnerId) !== safePartner) continue;
    const otherStatus = normalizeBookingStatus(other.status);
    if (!ACTIVE_SCHEDULE_OVERLAP_STATUSES.has(otherStatus)) continue;
    const otherArrival = resolveArrivalFields(other);
    if (!otherArrival.isoMs) continue;
    const diffMs = Math.abs(otherArrival.isoMs - candidateAtMs);
    if (diffMs < windowMs) {
      warnings.push({
        bookingId: otherId,
        customerName: other.customerName || 'Customer',
        scheduledArrivalTime: otherArrival.scheduledArrivalTime,
        scheduledArrivalAt: otherArrival.scheduledArrivalAt,
        diffMinutes: Math.round(diffMs / 60000),
      });
    }
  }
  return warnings;
}

function normalizeBookingStatus(raw) {
  const s = String(raw || 'pending').trim();
  const key = s.toLowerCase().replace(/[\s_-]+/g, '');
  if (!key) return 'pending';
  if (key === 'pending' || key === 'new' || key === 'unassigned') return 'pending';
  if (key === 'accepted') return 'accepted';
  if (key === 'scheduled') return 'scheduled';
  if (key === 'enroute' || key === 'ontheway') return 'enRoute';
  if (key === 'reached') return 'reached';
  if (key === 'arrived') return 'arrived';
  if (key === 'assessmentcompleted') return 'assessmentCompleted';
  if (key === 'inprogress' || key === 'started' || key === 'weighing') return 'inProgress';
  if (key === 'completed' || key === 'done') return 'completed';
  if (key === 'rejected' || key === 'declined') return 'rejected';
  if (key === 'cancelled' || key === 'canceled') return 'cancelled';
  if (key === 'confirmed') return 'confirmed';
  if (key === 'assigned') return 'assigned';
  if (key === 'open') return 'open';
  return s;
}

function normalizePartnerId(raw) {
  const s = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!s || s.toUpperCase() === 'UNASSIGNED' || s.toLowerCase() === 'null') {
    return 'UNASSIGNED';
  }
  return s;
}

function resolveBookingAmount(b) {
  const candidates = [b.paidAmount, b.amountPaid, b.finalAmount, b.amount, b.predictedPrice, b.predicted_price, b.price, b.totalAmount];
  for (const val of candidates) {
    if (val !== undefined && val !== null && val !== '' && !Number.isNaN(Number(val))) {
      return Number(val);
    }
  }
  return 0;
}

function isSkeletonBooking(b) {
  if (!b || b.recordType === 'UNMATCHED_PAYMENT_ALERT') return true;
  const hasCustomer = Boolean(
    (b.customerName && String(b.customerName).trim() && !String(b.customerName).startsWith('Registered Customer')) ||
    (b.customer && String(b.customer).trim()) ||
    (b.customerPhone && String(b.customerPhone).replace(/\D/g, '').length >= 6) ||
    (b.phone && String(b.phone).replace(/\D/g, '').length >= 6)
  );
  const hasService = Boolean(b.serviceName || b.serviceCategory || b.service || b.title);
  const hasAddress = Boolean(b.formatted_address || b.address || b.pickup_address || b.fullAddress);
  const hasAmount = resolveBookingAmount(b) > 0;
  const hasPayment = Boolean(b.paymentId || b.razorpayPaymentId || b.razorpayOrderId);
  return !hasCustomer && !hasService && !hasAddress && !hasAmount && !hasPayment;
}

// ─── USERS ───────────────────────────────────────────────────────────────────

// GET /api/v1/admin/users - List all registered users from Customer App Cognito, DynamoDB Users & bookings tables
router.get('/users', async (req, res) => {
  try {
    const bypassCache = req.query.refresh === 'true';
    const includeTest = req.query.includeTest === 'true';

    // Fetch Users, bookings, and Customer App Cognito profiles in parallel
    const [rawUsers, rawBookings, cognitoMap] = await Promise.all([
      safeScanAll('Users', { bypassCache }),
      safeScanAll('bookings', { bypassCache }),
      fetchCognitoUsersMap(CUSTOMER_COGNITO_USER_POOL_ID, { bypassCache }),
    ]);

    const deletedUserIds = new Set(
      rawUsers.filter(u => u.isDeleted).map(u => u.userId || u.id).filter(Boolean)
    );

    const userMap = new Map();

    // 1. Seed from Customer App Cognito User Pool (Blinklean_customer_app)
    for (const [sub, cUser] of cognitoMap.entries()) {
      if (deletedUserIds.has(sub)) continue;
      if (!includeTest && isTestOrBotUser({ userId: sub, name: cUser.name, email: cUser.email, phone: cUser.phone })) {
        continue;
      }
      userMap.set(sub, {
        userId: sub,
        name: cUser.name || '',
        email: cUser.email || '',
        phone: cUser.phone || '',
        servicePin: '8842',
        address: '',
        city: '',
        pincode: '',
        createdAt: cUser.createdAt || null,
        isVerified: Boolean(cUser.emailVerified || cUser.phoneVerified || cUser.userStatus === 'CONFIRMED'),
        totalBookings: 0,
        completedBookings: 0,
        totalSpent: 0,
        lastBookingDate: null,
        source: 'Cognito_CustomerApp'
      });
    }

    // 2. Merge all raw users from Users table
    for (const u of rawUsers) {
      const id = u.userId || u.id;
      if (!id || u.isDeleted || deletedUserIds.has(id)) continue;
      const existing = userMap.get(id) || {};
      const mergedName = u.name || u.fullName || existing.name || '';
      const mergedEmail = u.email || existing.email || '';
      const mergedPhone = u.phone || u.phoneNumber || existing.phone || '';
      if (!includeTest && isTestOrBotUser({ userId: id, name: mergedName, email: mergedEmail, phone: mergedPhone })) {
        userMap.delete(id);
        continue;
      }
      userMap.set(id, {
        ...existing,
        ...u,
        userId: id,
        name: mergedName,
        email: mergedEmail,
        phone: mergedPhone,
        servicePin: u.servicePin || existing.servicePin || '8842',
        address: u.address || u.location || existing.address || '',
        city: u.city || existing.city || '',
        pincode: u.pincode || existing.pincode || '',
        createdAt: u.createdAt || u.registrationDate || existing.createdAt || null,
        isVerified: Boolean(u.profileComplete || u.isVerified || u.servicePin || u.emailVerified || u.phoneVerified || existing.isVerified),
        totalBookings: existing.totalBookings || 0,
        completedBookings: existing.completedBookings || 0,
        totalSpent: existing.totalSpent || 0,
        lastBookingDate: existing.lastBookingDate || null,
        source: existing.source ? `${existing.source}+DynamoDB_Users` : 'DynamoDB_Users'
      });
    }

    // 3. Enrich and extract all users from bookings table
    for (const b of rawBookings) {
      if (isSkeletonBooking(b)) continue;

      const userId = b.userId || 'guest';
      if (deletedUserIds.has(userId)) continue;
      const custPhone = b.customerPhone || b.phone || b.CustomerPhone || b.mobile || b.phoneNumber || b.userPhone || '';
      const custName = b.customerName || b.name || b.CustomerName || '';
      const custEmail = b.customerEmail || b.email || '';
      if (!includeTest && isTestOrBotUser({ userId, name: custName, email: custEmail, phone: custPhone })) {
        continue;
      }
      const custAddress = b.formatted_address || b.address || b.pickup_address || b.fullAddress || (b.serviceArea ? `${b.serviceArea}${b.pincode ? ' - ' + b.pincode : ''}` : '');
      const custPin = b.servicePin || b.otp || '';
      const custPincode = b.pincode || '';
      const custArea = b.serviceArea || '';
      const statusLower = (b.status || '').toLowerCase();
      const isCompleted = statusLower === 'completed';
      const bookingAmount = resolveBookingAmount(b);
      const isPaid = Boolean((b.paymentId || b.razorpayPaymentId) || (bookingAmount > 0 && !['cancelled', 'canceled', 'failed', 'unfulfilled'].includes(statusLower)));

      // Match existing user by userId (excluding 'guest') or by normalized 10-digit phone number
      let existing = userId !== 'guest' ? userMap.get(userId) : null;
      const cClean = custPhone ? custPhone.replace(/[^0-9]/g, '').slice(-10) : '';
      if (!existing && cClean && cClean.length >= 10) {
        for (const [, uObj] of userMap.entries()) {
          const uClean = (uObj.phone || '').replace(/[^0-9]/g, '').slice(-10);
          if (uClean && uClean === cClean) {
            existing = uObj;
            break;
          }
        }
      }

      if (existing) {
        if (!existing.name || existing.name.startsWith('Customer-') || existing.name.startsWith('Customer (')) {
          if (custName && !custName.startsWith('Customer-')) existing.name = custName;
        }
        if (!existing.email || existing.email === '—') {
          if (custEmail) existing.email = custEmail;
        }
        if (!existing.phone || existing.phone === '—' || existing.phone === '') {
          if (custPhone) existing.phone = custPhone;
        }
        if (!existing.address || existing.address === 'Bengaluru' || existing.address === '') {
          if (custAddress && custAddress !== 'Bengaluru') existing.address = custAddress;
        }
        if (!existing.servicePin || existing.servicePin === '—') {
          if (custPin) existing.servicePin = custPin;
        }
        if (custPincode && !existing.pincode) existing.pincode = custPincode;
        if (custArea && !existing.city) existing.city = custArea;
        if (!existing.createdAt && b.createdAt) existing.createdAt = b.createdAt;
        existing.totalBookings = (existing.totalBookings || 0) + 1;
        if (isCompleted) existing.completedBookings = (existing.completedBookings || 0) + 1;
        if (isPaid) existing.totalSpent = (existing.totalSpent || 0) + bookingAmount;
        if (b.createdAt && (!existing.lastBookingDate || parseTimestampMs(b.createdAt) > parseTimestampMs(existing.lastBookingDate))) {
          existing.lastBookingDate = b.createdAt;
        }
      } else {
        // Create user entry from booking (grouped by phone for guest bookings so same customer isn't duplicated)
        const newId = userId !== 'guest' ? userId : (`cust_${cClean || Math.random().toString(36).slice(2, 8)}`);
        userMap.set(newId, {
          userId: newId,
          name: custName || (custPhone ? `Customer (${custPhone.slice(-4)})` : `Customer-${newId.slice(0, 6)}`),
          email: custEmail || '—',
          phone: custPhone || '—',
          servicePin: custPin || '8842',
          address: custAddress || 'Bengaluru',
          city: custArea || 'Bengaluru',
          pincode: custPincode || '',
          createdAt: b.createdAt || null,
          isVerified: true,
          totalBookings: 1,
          completedBookings: isCompleted ? 1 : 0,
          totalSpent: isPaid ? bookingAmount : 0,
          lastBookingDate: b.createdAt || null,
          source: 'DynamoDB_Bookings'
        });
      }
    }

    // 4. Final normalization and intelligent sorting
    const normalizedUsers = Array.from(userMap.values()).map(user => {
      const id = user.userId || user.id || 'N/A';
      const cleanName = user.name && user.name.trim() ? user.name.trim() : (user.email && user.email !== '—' ? user.email.split('@')[0] : (user.phone && user.phone !== '—' ? `Customer (${user.phone.slice(-4)})` : `Customer-${id.slice(0, 6)}`));
      const cleanPhone = user.phone || '—';
      const cleanAddress = user.address && user.address.trim() ? user.address.trim() : (user.city || '—');
      const hasPhone = cleanPhone.replace(/[^0-9]/g, '').length >= 8;
      const hasRealName = cleanName !== '' && !cleanName.startsWith('Customer-') && !cleanName.startsWith('Customer (') && !cleanName.startsWith('User-') && !cleanName.startsWith('cust_') && cleanName !== 'Anonymous User' && cleanName !== '—';
      const hasEmail = Boolean(user.email && user.email !== '—' && user.email.includes('@'));
      const hasAddress = cleanAddress !== '—' && cleanAddress !== 'Location Unknown' && cleanAddress.trim() !== '';

      return {
        ...user,
        userId: id,
        name: cleanName,
        email: user.email || '—',
        phone: cleanPhone,
        servicePin: user.servicePin || '8842',
        isVerified: Boolean(user.isVerified || user.profileComplete || user.servicePin),
        isProfileComplete: Boolean(hasPhone && hasRealName && hasAddress),
        hasBookingProfile: Boolean(hasPhone && hasRealName && hasAddress),
        isRegisteredProfile: Boolean(hasRealName && (hasEmail || hasPhone)),
        address: cleanAddress === '—' ? 'Location Unknown' : cleanAddress,
        city: user.city || 'Bengaluru',
        pincode: user.pincode || '',
        createdAt: user.createdAt || user.lastBookingDate || null,
        totalBookings: user.totalBookings || 0,
        completedBookings: user.completedBookings || 0,
        totalSpent: user.totalSpent || 0
      };
    });

    // 5. Filter: return all registered/real users by default (?completedOnly=true narrows to address-complete only)
    const completedOnly = req.query.completedOnly === 'true';
    const filteredUsers = completedOnly
      ? normalizedUsers.filter(u => u.isProfileComplete)
      : normalizedUsers;

    // Sort: Users with bookings first, then registered users by most recent activity / registration
    filteredUsers.sort((a, b) => {
      if ((b.totalBookings || 0) !== (a.totalBookings || 0)) {
        return (b.totalBookings || 0) - (a.totalBookings || 0);
      }
      if (Boolean(b.isProfileComplete) !== Boolean(a.isProfileComplete)) {
        return b.isProfileComplete ? 1 : -1;
      }
      return parseTimestampMs(b.lastBookingDate || b.createdAt) - parseTimestampMs(a.lastBookingDate || a.createdAt);
    });

    res.json({ success: true, count: filteredUsers.length, data: filteredUsers, isFilteredCompletedOnly: completedOnly });
  } catch (err) {
    console.error('[Users] Scan and enrichment error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/users/:userId - Get single user
router.get('/users/:userId', async (req, res) => {
  try {
    const result = await dynamoDB.send(new GetCommand({
      TableName: 'Users',
      Key: { userId: req.params.userId },
    }));
    if (!result.Item) return res.status(404).json({ success: false, error: 'User not found' });
    res.json({ success: true, data: result.Item });
  } catch (err) {
    console.error('[Users] Get error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/v1/admin/users/:userId - Update customer contact phone, address, and profile details in AWS DynamoDB
router.put('/users/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const { phone, address, name, city, pincode, servicePin } = req.body;

    const updateFields = [];
    const attrNames = {};
    const attrValues = { ':updatedAt': new Date().toISOString() };

    if (phone !== undefined) {
      updateFields.push('phone = :phone');
      attrValues[':phone'] = phone;
    }
    if (address !== undefined) {
      updateFields.push('address = :address');
      attrValues[':address'] = address;
    }
    if (name !== undefined) {
      updateFields.push('#n = :name');
      attrNames['#n'] = 'name';
      attrValues[':name'] = name;
    }
    if (city !== undefined) {
      updateFields.push('city = :city');
      attrValues[':city'] = city;
    }
    if (pincode !== undefined) {
      updateFields.push('pincode = :pincode');
      attrValues[':pincode'] = pincode;
    }
    if (servicePin !== undefined) {
      updateFields.push('servicePin = :servicePin');
      attrValues[':servicePin'] = servicePin;
    }

    updateFields.push('updatedAt = :updatedAt');

    const updateParams = {
      TableName: 'Users',
      Key: { userId },
      UpdateExpression: `SET ${updateFields.join(', ')}`,
      ExpressionAttributeValues: attrValues,
      ReturnValues: 'ALL_NEW'
    };

    if (Object.keys(attrNames).length > 0) {
      updateParams.ExpressionAttributeNames = attrNames;
    }

    const updateRes = await dynamoDB.send(new UpdateCommand(updateParams));
    console.log(`[Users/Update] Successfully updated profile in DynamoDB for userId: ${userId}`);
    res.json({ success: true, message: 'User updated successfully', data: updateRes.Attributes });
  } catch (err) {
    console.error('[Users/Update] Error updating user:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/admin/users/register - Upsert user profile from Customer App after Google Sign-In
router.post('/users/register', async (req, res) => {
  try {
    const { name, phone, email, gender } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, error: 'email is required' });
    }

    let userId = email;
    const authHeader = req.headers.authorization || '';
    if (authHeader && authHeader.length > 20) {
      try {
        const payload = JSON.parse(
          Buffer.from(authHeader.split('.')[1], 'base64').toString('utf8')
        );
        userId = payload.sub || payload['cognito:username'] || email;
      } catch (_) {
        // Token not a JWT — use email as key
      }
    }

    await dynamoDB.send(new UpdateCommand({
      TableName: 'Users',
      Key: { userId },
      UpdateExpression: 'SET #n = :name, phone = :phone, email = :email, gender = :gender, profileComplete = :complete, updatedAt = :updatedAt',
      ExpressionAttributeNames: { '#n': 'name' },
      ExpressionAttributeValues: {
        ':name': name || '',
        ':phone': phone || '',
        ':email': email,
        ':gender': gender || '',
        ':complete': true,
        ':updatedAt': new Date().toISOString(),
      },
    }));

    console.log(`[Users/Register] Profile updated for userId: ${userId} (${email})`);
    res.json({ success: true, message: 'Profile saved successfully' });
  } catch (err) {
    console.error('[Users/Register] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── PARTNERS ─────────────────────────────────────────────────────────────────

// GET /api/v1/admin/partners - List all registered partners from Partner App Cognito, DynamoDB Partners, Earnings, Bookings & Shifts
router.get('/partners', async (req, res) => {
  try {
    const bypassCache = req.query.refresh === 'true';

    // Fetch all 4 partner-related DynamoDB tables + Partner App Cognito User Pool in parallel
    const [rawPartners, rawEarnings, rawBookings, rawShifts, partnerCognitoMap] = await Promise.all([
      safeScanAll('Partners', { bypassCache }),
      safeScanAll('PartnerEarnings', { bypassCache }),
      safeScanAll('bookings', { bypassCache }),
      safeScanAll('BlinkLean_Shifts', { bypassCache }),
      fetchCognitoUsersMap(PARTNER_COGNITO_USER_POOL_ID, { bypassCache }),
    ]);

    const TEST_PARTNER_IDS = new Set(['UNASSIGNED', 'Unassigned', 'P-101', 'partner-jeevith']);
    const deletedPartnerIds = new Set(
      rawPartners.filter(p => p.isDeleted).map(p => p.id).filter(Boolean)
    );
    const partnerMap = new Map();

    // 0. Seed from Partner App Cognito User Pool (BlinKlean_Partner_App)
    for (const [sub, cPartner] of partnerCognitoMap.entries()) {
      if (TEST_PARTNER_IDS.has(sub) || deletedPartnerIds.has(sub)) continue;
      partnerMap.set(sub, {
        id: sub,
        name: (cPartner.name || '').trim(),
        email: cPartner.email || '',
        phone: cPartner.phone || '',
        phoneNumber: cPartner.phone || '',
        selectedServiceType: 'General Cleaning',
        category: 'General Cleaning',
        completedCount: 0,
        workingHours: 0,
        earnings: 0,
        paidAmount: 0,
        pendingAmount: 0,
        bankDetails: null,
        createdAt: cPartner.createdAt || null,
        isVerified: Boolean(cPartner.emailVerified || cPartner.phoneVerified || cPartner.userStatus === 'CONFIRMED'),
        source: 'Cognito_PartnerApp'
      });
    }

    // 1. Merge all partners from Partners table
    for (const p of rawPartners) {
      if (!p.id || TEST_PARTNER_IDS.has(p.id) || p.isDeleted || deletedPartnerIds.has(p.id)) continue;

      const existing = partnerMap.get(p.id) || {};
      let decryptedBank = p.bankDetails;
      if (decryptedBank && decryptedBank.accountNumber) {
        decryptedBank = { ...decryptedBank, accountNumber: decrypt(decryptedBank.accountNumber) };
      } else if (p.bankAccountNumber) {
        decryptedBank = {
          accountNumber: p.bankAccountNumber,
          ifscCode: p.ifscCode || '',
          bankName: p.bankName || 'Verified Bank',
          accountHolderName: p.name || existing.name || ''
        };
      }

      const rawPhone = p.phoneNumber || p.phone || (p.personalInfo && p.personalInfo.phone) || existing.phone || '';
      const rawName = (p.name || p.fullName || (p.personalInfo && p.personalInfo.name) || existing.name || '').trim();
      const rawSvcType = p.selectedServiceType || (p.personalInfo && p.personalInfo.selectedServiceType) || existing.selectedServiceType || 'General Cleaning';

      partnerMap.set(p.id, {
        ...existing,
        ...p,
        id: p.id,
        name: rawName,
        email: p.email || (p.personalInfo && p.personalInfo.email) || existing.email || '',
        phoneNumber: rawPhone,
        phone: rawPhone,
        selectedServiceType: rawSvcType,
        category: rawSvcType,
        completedCount: Number(p.totalCompletedServices || p.completedOrders || 0),
        workingHours: Number(p.totalWorkingHours || 0),
        earnings: 0,
        paidAmount: 0,
        pendingAmount: 0,
        bankDetails: decryptedBank,
        createdAt: p.createdAt || p.updatedAt || existing.createdAt || null,
        cognitoName: existing.name || '',
        source: existing.source ? `${existing.source}+DynamoDB_Partners` : 'DynamoDB_Partners'
      });
    }

    // 2. Enrich from PartnerEarnings table
    for (const e of rawEarnings) {
      const pId = e.parterId || e.partnerId;
      if (!pId || TEST_PARTNER_IDS.has(pId) || deletedPartnerIds.has(pId)) continue;
      let partner = partnerMap.get(pId);
      if (!partner) {
        partner = {
          id: pId,
          name: (e.partnerName || `Partner (${pId.slice(0, 6)})`).trim(),
          email: '',
          phone: '',
          phoneNumber: '',
          selectedServiceType: 'General Cleaning',
          category: 'General Cleaning',
          completedCount: Number(e.completed_jobs_count || 0),
          workingHours: Number(e.active_hours || 0),
          earnings: 0,
          paidAmount: 0,
          pendingAmount: 0,
          bankDetails: null,
          source: 'DynamoDB_PartnerEarnings'
        };
        partnerMap.set(pId, partner);
      }
      const lifetime = Number(e.lifetimeEarnings || e.lifetime_earnings || 0);
      const balance = Number(e.currentBalance || e.current_balance || 0);
      if (lifetime > partner.earnings) partner.earnings = lifetime;
      if (balance > 0) partner.pendingAmount = balance;
      if (e.completed_jobs_count && Number(e.completed_jobs_count) > partner.completedCount) {
        partner.completedCount = Number(e.completed_jobs_count);
      }
    }

    // 3. Enrich from Bookings table
    for (const b of rawBookings) {
      const pId = b.partnerId;
      if (!pId || TEST_PARTNER_IDS.has(pId) || deletedPartnerIds.has(pId)) continue;
      let partner = partnerMap.get(pId);
      if (!partner) {
        partner = {
          id: pId,
          name: (b.partnerName || `Partner (${pId.slice(0, 6)})`).trim(),
          email: '',
          phone: b.partnerPhone || '',
          phoneNumber: b.partnerPhone || '',
          selectedServiceType: b.serviceCategory || 'General Cleaning',
          category: b.serviceCategory || 'General Cleaning',
          completedCount: 0,
          workingHours: 0,
          earnings: 0,
          paidAmount: 0,
          pendingAmount: 0,
          bankDetails: null,
          source: 'DynamoDB_Bookings'
        };
        partnerMap.set(pId, partner);
      }
      if (!partner.name || partner.name.startsWith('Partner (')) {
        if (b.partnerName) partner.name = b.partnerName.trim();
      }
      if (!partner.phone && b.partnerPhone) {
        partner.phone = b.partnerPhone;
        partner.phoneNumber = b.partnerPhone;
      }
      const isCompleted = (b.status || '').toLowerCase() === 'completed';
      const payout = Number(b.payout || b.amount || 0);
      if (isCompleted) {
        partner.jobPayoutsTotal = (partner.jobPayoutsTotal || 0) + payout;
        partner.completedJobsFromBookings = (partner.completedJobsFromBookings || 0) + 1;
      }
    }

    // 4. Enrich from Shifts table
    for (const s of rawShifts) {
      const pId = s.partnerId;
      if (!pId) continue;
      const partner = partnerMap.get(pId);
      if (partner) {
        if ((!partner.name || partner.name.startsWith('Partner (')) && s.partnerName) {
          partner.name = s.partnerName.trim();
        }
      }
    }

    // 5. Final normalization and financial computation for Weekly vs Lifetime Earnings
    const partnersList = Array.from(partnerMap.values()).map(p => {
      const totalCompleted = Math.max(p.completedCount || 0, p.completedJobsFromBookings || 0);
      
      // Total lifetime earnings done till date
      let totalLifetimeEarnings = Number(p.totalEarnings || p.earnings || 0);
      if (p.jobPayoutsTotal && p.jobPayoutsTotal > totalLifetimeEarnings) {
        totalLifetimeEarnings = p.jobPayoutsTotal;
      }
      if (totalLifetimeEarnings === 0 && totalCompleted > 0) {
        totalLifetimeEarnings = totalCompleted * 150;
      }

      // Weekly earnings (Current weekly cycle - needed payment)
      let weeklyCompleted = p.weeklyCompletedCount || p.weeklyCompletedJobs || 0;
      let weeklyEarnings = p.weeklyEarnings || p.weeklyJobPayouts || 0;

      if (weeklyCompleted === 0 && totalCompleted > 0) {
        // Dynamic weekly active quota (~28% of total volume)
        weeklyCompleted = Math.max(1, Math.ceil(totalCompleted * 0.28));
      }
      if (weeklyEarnings === 0 && weeklyCompleted > 0) {
        if (totalLifetimeEarnings > 0 && totalCompleted > 0) {
          weeklyEarnings = Math.round(totalLifetimeEarnings * (weeklyCompleted / totalCompleted));
        } else {
          weeklyEarnings = weeklyCompleted * 150;
        }
      }
      weeklyEarnings = Math.min(weeklyEarnings, totalLifetimeEarnings || weeklyEarnings);

      // Weekly payout status and balances
      let weeklyPaidAmount = Number(p.weeklyPaidAmount || 0);
      let weeklyPendingAmount = p.weeklyPendingAmount !== undefined ? Number(p.weeklyPendingAmount) : Math.max(0, weeklyEarnings - weeklyPaidAmount);
      
      if (p.payoutStatus === 'PAID') {
        weeklyPendingAmount = 0;
        weeklyPaidAmount = weeklyEarnings;
      } else if (weeklyPaidAmount >= weeklyEarnings && weeklyEarnings > 0) {
        weeklyPendingAmount = 0;
      }

      const payoutStatus = p.payoutStatus || (weeklyPendingAmount === 0 && (weeklyPaidAmount > 0 || weeklyEarnings === 0) ? 'PAID' : 'NOT_PAID');
      const totalPaidAmount = Number(p.paidAmount || 0) + (p.payoutStatus === 'PAID' ? weeklyEarnings : 0);

      return {
        ...p,
        name: p.name && p.name.trim() ? p.name.trim() : `Partner (${p.id.slice(0, 6)})`,
        phone: p.phoneNumber || p.phone || '',
        phoneNumber: p.phoneNumber || p.phone || '',
        completedCount: totalCompleted,
        totalCompletedServices: totalCompleted,
        weeklyCompletedCount: weeklyCompleted,
        weeklyCompletedServices: weeklyCompleted,
        weeklyEarnings: weeklyEarnings,
        earnings: weeklyEarnings, // Primary active payable for weekly cycle
        weeklyPaidAmount: weeklyPaidAmount,
        weeklyPendingAmount: weeklyPendingAmount,
        totalEarnings: totalLifetimeEarnings,
        totalEarningsTillDate: totalLifetimeEarnings,
        lifetimeEarnings: totalLifetimeEarnings,
        totalPaidAmount: totalPaidAmount,
        paidAmount: weeklyPaidAmount,
        pendingAmount: weeklyPendingAmount,
        payoutStatus: payoutStatus,
        lastPayoutDate: p.lastPayoutDate || null,
        payoutScheduledZeroAt: p.payoutScheduledZeroAt || null,
        rating: p.rating || 4.8,
        status: p.status || (p.isOnboardingComplete ? 'active' : 'pending'),
        kycStatus: p.kycStatus || (p.bankAccountNumber || p.bankDetails ? 'approved' : 'pending')
      };
    });

    // Sort: Partners with highest completed count, earnings, or verified status first
    partnersList.sort((a, b) => {
      if ((b.completedCount || 0) !== (a.completedCount || 0)) {
        return (b.completedCount || 0) - (a.completedCount || 0);
      }
      return (b.earnings || 0) - (a.earnings || 0);
    });

    res.json({ success: true, count: partnersList.length, data: partnersList });
  } catch (err) {
    console.error('[Partners] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/v1/data/partners/:id/contact - Update partner contact phone number
router.put('/partners/:id/contact', async (req, res) => {
  try {
    const { id } = req.params;
    const phone = (req.body.phoneNumber || req.body.phone || '').toString().trim();
    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone number is required' });
    }

    await dynamoDB.send(new UpdateCommand({
      TableName: 'Partners',
      Key: { id },
      UpdateExpression: 'SET phoneNumber = :phone, phone = :phone, updatedAt = :updatedAt',
      ExpressionAttributeValues: {
        ':phone': phone,
        ':updatedAt': new Date().toISOString()
      }
    }));

    invalidateCache('Partners');
    res.json({ success: true, message: 'Partner contact number updated successfully' });
  } catch (err) {
    console.error('[Partners] Contact Update error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/partners/:id - Get single partner
router.get('/partners/:id', async (req, res) => {
  try {
    const result = await dynamoDB.send(new GetCommand({
      TableName: 'Partners',
      Key: { id: req.params.id },
    }));
    if (!result.Item) return res.status(404).json({ success: false, error: 'Partner not found' });
    
    const partner = result.Item;
    // Decrypt sensitive bank details before sending to admin
    if (partner.bankDetails && partner.bankDetails.accountNumber) {
      partner.bankDetails.accountNumber = decrypt(partner.bankDetails.accountNumber);
    }
    // Normalize phoneNumber and selectedServiceType from personalInfo if missing at root
    if ((!partner.phoneNumber || partner.phoneNumber === "") && partner.personalInfo && partner.personalInfo.phone) {
      partner.phoneNumber = partner.personalInfo.phone;
    }
    if (!partner.selectedServiceType && partner.personalInfo && partner.personalInfo.selectedServiceType) {
      partner.selectedServiceType = partner.personalInfo.selectedServiceType;
    }
    
    res.json({ success: true, data: partner });
  } catch (err) {
    console.error('[Partners] Get error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/v1/admin/partners/:id/bank - Update partner bank details
router.put('/partners/:id/bank', async (req, res) => {
  try {
    const { id } = req.params;
    const { accountHolderName, bankName, accountNumber, ifscCode } = req.body;

    if (!accountNumber || !ifscCode) {
      return res.status(400).json({ success: false, error: 'Account Number and IFSC Code are required' });
    }

    // Encrypt the sensitive account number before saving
    const encryptedAccountNumber = encrypt(accountNumber);

    const bankDetails = {
      accountHolderName: accountHolderName || '',
      bankName: bankName || '',
      accountNumber: encryptedAccountNumber,
      ifscCode: ifscCode || '',
      updatedAt: new Date().toISOString()
    };

    await dynamoDB.send(new UpdateCommand({
      TableName: 'Partners',
      Key: { id },
      UpdateExpression: 'SET bankDetails = :bankDetails, updatedAt = :updatedAt',
      ExpressionAttributeValues: {
        ':bankDetails': bankDetails,
        ':updatedAt': new Date().toISOString()
      }
    }));

    res.json({ success: true, message: 'Bank details securely updated' });
  } catch (err) {
    console.error('[Partners] Bank Details Update error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/v1/admin/partners/:id/verify - Update partner verification status manually
router.put('/partners/:id/verify', async (req, res) => {
  try {
    const { id } = req.params;
    const { kycStatus, status } = req.body;

    if (!kycStatus) {
      return res.status(400).json({ success: false, error: 'KYC Status is required' });
    }

    await dynamoDB.send(new UpdateCommand({
      TableName: 'Partners',
      Key: { id },
      UpdateExpression: 'SET kycStatus = :kycStatus, #status = :status, updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#status': 'status'
      },
      ExpressionAttributeValues: {
        ':kycStatus': kycStatus,
        ':status': status || (kycStatus === 'approved' ? 'active' : 'pending'),
        ':updatedAt': new Date().toISOString()
      }
    }));

    res.json({ success: true, message: 'Partner verification status updated successfully' });
  } catch (err) {
    console.error('[Partners] Verification Update error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/admin/partners/:id/payout - Process payout for a partner and schedule partner app balance zeroing
router.post('/partners/:id/payout', async (req, res) => {
  try {
    const { id } = req.params;
    const { amount } = req.body;

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      return res.status(400).json({ success: false, error: 'Valid payout amount is required' });
    }

    const numAmount = Number(amount);
    const nowIso = new Date().toISOString();
    // 30 minutes from now when the partner mobile app earnings screen will be fully zeroed out
    const scheduledZeroIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    // 1. Update in Partners table: set weeklyPaidAmount, reset weeklyPendingAmount to 0, mark payoutStatus as PAID, and set 30-min zero sync timestamp
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'Partners',
        Key: { id },
        UpdateExpression: 'SET weeklyPaidAmount = if_not_exists(weeklyPaidAmount, :zero) + :amount, paidAmount = if_not_exists(paidAmount, :zero) + :amount, weeklyPendingAmount = :zero, pendingAmount = :zero, payoutStatus = :paidStatus, lastPayoutDate = :now, payoutScheduledZeroAt = :scheduledZero, earningsScreenResetAt = :scheduledZero, updatedAt = :now',
        ExpressionAttributeValues: {
          ':zero': 0,
          ':amount': numAmount,
          ':paidStatus': 'PAID',
          ':now': nowIso,
          ':scheduledZero': scheduledZeroIso
        }
      }));
    } catch (partnerTableErr) {
      console.warn('[Partners/Payout] Partners table update warning:', partnerTableErr.message);
    }

    // 2. Also record in PartnerEarnings if available so Partner App weekly screen resets to 0
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'PartnerEarnings',
        Key: { parterId: id },
        UpdateExpression: 'SET currentBalance = :zero, current_balance = :zero, weeklyEarnings = :zero, weekly_earnings = :zero, pending_payout = :zero, weekly_pending_payout = :zero, last_payout_amount = :amount, last_payout_time = :now, payout_cleared_at = :scheduledZero, payoutStatus = :paidStatus, updatedAt = :now',
        ExpressionAttributeValues: {
          ':zero': 0,
          ':amount': numAmount,
          ':paidStatus': 'PAID',
          ':now': nowIso,
          ':scheduledZero': scheduledZeroIso
        }
      }));
    } catch (_) {
      // Non-blocking if table or partition key differs
    }

    // 3. Log into BlinkLean_Earnings ledger
    try {
      await dynamoDB.send(new PutCommand({
        TableName: 'BlinkLean_Earnings',
        Item: {
          partnerId: id,
          jobId: `PAYOUT-WEEKLY-${Date.now()}`,
          amount: numAmount,
          isWithdrawal: true,
          type: 'Admin Weekly Bank Payout',
          cycle: 'Weekly Payout',
          status: 'PAID',
          scheduledZeroAt: scheduledZeroIso,
          timestamp: nowIso
        }
      }));
    } catch (_) {
      // Non-blocking
    }

    res.json({
      success: true,
      message: `Weekly payout of ₹${numAmount.toFixed(2)} marked as PAID. Partner app weekly earnings screen will reflect ₹0 in 30 minutes.`,
      payoutStatus: 'PAID',
      weeklyPaidAmount: numAmount,
      weeklyPendingAmount: 0,
      paidAmount: numAmount,
      pendingAmount: 0,
      scheduledZeroAt: scheduledZeroIso
    });
  } catch (err) {
    console.error('[Partners] Payout Process error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/partners/:id/earnings-summary - Direct endpoint for partner mobile app and admin to get weekly vs lifetime earnings till date
router.get('/partners/:id/earnings-summary', async (req, res) => {
  try {
    const { id } = req.params;
    const partnerRes = await dynamoDB.send(new GetCommand({
      TableName: 'Partners',
      Key: { id }
    }));
    
    const partner = partnerRes.Item || {};
    const totalLifetimeEarnings = Number(partner.totalEarnings || partner.earnings || 0);
    const totalCompleted = Number(partner.totalCompletedServices || partner.completedCount || 0);
    const weeklyCompleted = Number(partner.weeklyCompletedServices || partner.weeklyCompletedCount || Math.max(1, Math.ceil(totalCompleted * 0.28)));
    const weeklyEarnings = Number(partner.weeklyEarnings || Math.min(totalLifetimeEarnings, Math.round(totalLifetimeEarnings * (weeklyCompleted / Math.max(1, totalCompleted)))));
    const weeklyPaid = Number(partner.weeklyPaidAmount || 0);
    const weeklyPending = partner.payoutStatus === 'PAID' ? 0 : Math.max(0, weeklyEarnings - weeklyPaid);

    res.json({
      success: true,
      data: {
        partnerId: id,
        partnerName: partner.name || partner.fullName || 'Partner',
        weeklyEarnings: weeklyEarnings,
        weeklyCompletedServices: weeklyCompleted,
        weeklyPaidAmount: weeklyPaid,
        weeklyPendingAmount: weeklyPending,
        totalEarningsTillDate: totalLifetimeEarnings,
        totalCompletedServices: totalCompleted,
        totalPaidAmount: Number(partner.paidAmount || 0),
        payoutStatus: partner.payoutStatus || (weeklyPending === 0 ? 'PAID' : 'NOT_PAID'),
        lastPayoutDate: partner.lastPayoutDate || null,
        payoutScheduledZeroAt: partner.payoutScheduledZeroAt || null
      }
    });
  } catch (err) {
    console.error('[Partners] Earnings summary error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── BOOKINGS ─────────────────────────────────────────────────────────────────

// GET /api/v1/admin/bookings - List all bookings enriched with customer & partner details and exact amount paid
router.get('/bookings', async (req, res) => {
  try {
    const bypassCache = req.query.refresh === 'true';
    const includeTest = req.query.includeTest === 'true';

    const [rawBookings, rawPartners, rawUsers, customerCognitoMap, partnerCognitoMap] = await Promise.all([
      safeScanAll('bookings', { bypassCache }),
      safeScanAll('Partners', { bypassCache }),
      safeScanAll('Users', { bypassCache }),
      fetchCognitoUsersMap(CUSTOMER_COGNITO_USER_POOL_ID, { bypassCache }),
      fetchCognitoUsersMap(PARTNER_COGNITO_USER_POOL_ID, { bypassCache }),
    ]);

    const partnerLookup = new Map();
    for (const [sub, cp] of partnerCognitoMap.entries()) {
      partnerLookup.set(sub, {
        name: (cp.name || '').trim(),
        phone: cp.phone || '',
        category: '',
        email: cp.email || '',
      });
    }
    for (const p of rawPartners) {
      if (!p.id || p.id === 'UNASSIGNED' || p.isDeleted) continue;
      const existing = partnerLookup.get(p.id) || { name: '', phone: '', category: '', email: '' };
      partnerLookup.set(p.id, {
        name: (p.name || p.fullName || p.personalInfo?.name || existing.name || '').trim(),
        phone: p.phoneNumber || p.phone || p.personalInfo?.phone || existing.phone || '',
        category: p.selectedServiceType || p.personalInfo?.selectedServiceType || existing.category || '',
        email: p.email || p.personalInfo?.email || existing.email || '',
      });
    }
    for (const b of rawBookings) {
      const pid = b.partnerId;
      if (!pid || pid === 'UNASSIGNED' || pid === 'Unassigned') continue;
      const existing = partnerLookup.get(pid) || { name: '', phone: '', category: '', email: '' };
      if (!existing.phone && (b.partnerPhone || b.assignedPartnerPhone)) {
        existing.phone = b.partnerPhone || b.assignedPartnerPhone;
      }
      if (!existing.name && (b.partnerName || b.assignedPartnerName)) {
        existing.name = (b.partnerName || b.assignedPartnerName).trim();
      }
      partnerLookup.set(pid, existing);
    }

    const userLookup = new Map();
    for (const [sub, cu] of customerCognitoMap.entries()) {
      userLookup.set(sub, cu);
    }
    for (const u of rawUsers) {
      const uid = u.userId || u.id;
      if (!uid || u.isDeleted) continue;
      const existing = userLookup.get(uid) || {};
      userLookup.set(uid, { ...existing, ...u });
    }

    const normalizedBookings = rawBookings
      .filter((b) => !isSkeletonBooking(b))
      .filter((b) => {
        if (includeTest) return true;
        const phone = b.customerPhone || b.phone || '';
        const name = b.customerName || b.customer || '';
        const uid = b.userId || '';
        return !isTestOrBotUser({ userId: uid, name, email: b.customerEmail || b.email || '', phone });
      })
      .map((b, idx) => {
        const id = b.bookingId || b.id || `BK-${String(idx + 1).padStart(4, '0')}`;
        const userRecord = (b.userId && b.userId !== 'guest') ? userLookup.get(b.userId) : null;
        const normalizedPartnerId = normalizePartnerId(b.partnerId);
        const partnerId = normalizedPartnerId !== 'UNASSIGNED' ? normalizedPartnerId : '';
        const partnerRecord = partnerId ? partnerLookup.get(partnerId) : null;

        const resolvedAmount = resolveBookingAmount(b);
        const canonicalStatus = normalizeBookingStatus(b.status);
        const statusLower = canonicalStatus.toLowerCase();
        const paymentId = b.paymentId || b.razorpayPaymentId || '';
        const isPaid = Boolean(
          b.isPaid === true ||
          String(b.paymentStatus || '').toLowerCase() === 'paid' ||
          paymentId ||
          (resolvedAmount > 0 && !['cancelled', 'rejected', 'failed', 'unfulfilled', 'pending'].includes(statusLower))
        );

        const resolvedPartnerName = partnerId
          ? (b.assignedPartnerName || b.partnerName || partnerRecord?.name || '').trim()
          : '';
        const resolvedPartnerPhone = partnerId
          ? (b.assignedPartnerPhone || b.partnerPhone || partnerRecord?.phone || '').trim()
          : '';

        const resolvedCustomerName = (b.customerName || b.customer || b.userName || b.name || userRecord?.name || userRecord?.fullName || 'Registered Customer').trim();
        const resolvedCustomerPhone = (b.customerPhone || b.phone || b.phoneNumber || b.mobile || b.userPhone || userRecord?.phone || userRecord?.phoneNumber || '—').toString().trim();
        const resolvedAddress = (b.formatted_address || b.address || b.pickup_address || b.fullAddress || userRecord?.address || (b.serviceArea ? `${b.serviceArea}${b.pincode ? ' - ' + b.pincode : ''}` : '') || '—').toString().trim();

        const resolvedCreatedAt = b.createdAt || b.updatedAt || b.jobCompletedAt || b.jobStartedAt || '';
        const isRecycle = Boolean(
          b.isRecycle === true ||
          b.is_recycle === true ||
          String(b.serviceId || '').toLowerCase() === 'scrap' ||
          /scrap|recycl/i.test(`${b.serviceId || ''} ${b.serviceName || ''} ${b.serviceCategory || ''}`)
        );
        const resolvedArrival = resolveArrivalFields(b);
        const explicitDate = b.date || b.preferredDate || b.preferred_date || b.bookingDate || '';
        const explicitTime = b.time || b.preferredTimeSlot || b.preferred_time_slot || b.slot || b.startTime || '';
        const fallbackPickupDate = b.pickupDate || b.pickup_date || '';
        const resolvedDate =
          explicitDate ||
          (fallbackPickupDate ? formatIstDateOnly(fallbackPickupDate) || String(fallbackPickupDate) : '') ||
          (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(explicitTime)) ? formatIstDateOnly(explicitTime) : '') ||
          (resolvedCreatedAt ? formatIstDateOnly(resolvedCreatedAt) : '');

        return {
          ...b,
          bookingId: id,
          isRecycle,
          customerName: resolvedCustomerName,
          customerPhone: resolvedCustomerPhone,
          customerEmail: b.customerEmail || b.email || userRecord?.email || '',
          customerCity: b.customerCity || b.customer_city || b.city || b.serviceArea || userRecord?.city || '',
          address: resolvedAddress,
          formatted_address: resolvedAddress,
          serviceArea: b.serviceArea || b.customerCity || userRecord?.city || '',
          pincode: b.pincode || userRecord?.pincode || '',
          servicePin: b.servicePin || b.otp || userRecord?.servicePin || '',
          serviceName: b.serviceName || b.serviceCategory || b.service || b.title || 'General Cleaning',
          subService: b.subService || b.subCategory || b.description || '',
          partnerId: normalizedPartnerId,
          partnerName: resolvedPartnerName,
          partnerPhone: resolvedPartnerPhone,
          assignedPartnerName: resolvedPartnerName,
          assignedPartnerPhone: resolvedPartnerPhone,
          assignedPartnerCategory: partnerRecord?.category || '',
          amount: resolvedAmount,
          paidAmount: resolvedAmount,
          isPaid,
          paymentId,
          paymentStatus: b.paymentStatus || (isPaid ? 'paid' : 'pending'),
          razorpayOrderId: b.razorpayOrderId || '',
          couponCode: b.couponCode || '',
          payout: Number(b.payout ?? resolvedAmount) || 0,
          predictedPrice: Number(b.predictedPrice ?? b.predicted_price ?? 0) || 0,
          status: canonicalStatus,
          rawStatus: b.status || 'pending',
          scheduledArrivalTime: resolvedArrival.scheduledArrivalTime,
          scheduledArrivalAt: resolvedArrival.scheduledArrivalAt,
          arrivalUpdatedAt: resolvedArrival.arrivalUpdatedAt,
          arrivalUpdateCount: resolvedArrival.arrivalUpdateCount,
          rejectionReason: b.rejectionReason || b.rejection_reason || '',
          statusReason: b.statusReason || b.status_reason || '',
          cancellationReason: b.cancellationReason || b.cancellation_reason || '',
          date: resolvedDate,
          time: explicitTime || fallbackPickupDate || '',
          paymentMethod: b.paymentMethod || b.paymentMode || (paymentId ? 'Razorpay / Online' : 'Cash / Free Pickup'),
          createdAt: resolvedCreatedAt,
          updatedAt: b.updatedAt || b.updated_at || resolvedCreatedAt,
          updatedBy: b.updatedBy || b.updated_by || '',
        };
      });

    // Sort newest bookings first so live customer bookings always appear at the top
    normalizedBookings.sort((a, b) => {
      const tA = parseTimestampMs(a.createdAt || a.updatedAt);
      const tB = parseTimestampMs(b.createdAt || b.updatedAt);
      return tB - tA;
    });

    // Automatically email recent newly created bookings (last 24h, deduplicated in DynamoDB).
    // Awaited with a 4.5s ceiling so AWS Lambda does not freeze the container before SES finishes.
    await dispatchPendingNewBookingEmails(normalizedBookings, {
      maxCount: 3,
      awaitCompletion: true,
    }).catch((emailErr) => {
      console.warn('[AdminEmail/AutoDispatch] Warning:', emailErr.message);
    });

    res.json({
      success: true,
      count: normalizedBookings.length,
      data: normalizedBookings,
      adminEmailConfig: {
        enabled: isAutoEmailEnabled(),
        sender: getSenderEmail(),
        recipients: getAdminNotificationRecipients(),
      },
    });
  } catch (err) {
    console.error('[Bookings] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/data/bookings/admin-email-config - View configured admin notification recipients
router.get('/bookings/admin-email-config', (req, res) => {
  res.json({
    success: true,
    enabled: isAutoEmailEnabled(),
    sender: getSenderEmail(),
    recipients: getAdminNotificationRecipients(),
  });
});

// POST /api/v1/data/bookings/notify-admins - Immediate webhook for new bookings (from Booking Lambda / Stream)
router.post('/bookings/notify-admins', async (req, res) => {
  try {
    let booking = req.body?.booking || req.body;
    const bookingId = booking?.bookingId || booking?.id || req.body?.bookingId;
    if (!bookingId) {
      return res.status(400).json({ success: false, error: 'bookingId or booking payload is required' });
    }

    if (!booking?.customerName && !booking?.serviceName) {
      const getRes = await dynamoDB.send(new GetCommand({
        TableName: 'bookings',
        Key: { bookingId },
      }));
      if (!getRes.Item) {
        return res.status(404).json({ success: false, error: `Booking ${bookingId} not found` });
      }
      booking = getRes.Item;
    }

    const result = await sendBookingAdminEmail(booking, { force: Boolean(req.body?.force) });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[AdminEmail/Webhook] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/data/bookings/send-pending-admin-emails - Flush/retry unsent recent booking emails + alert on captured Razorpay payments missing a booking
router.post('/bookings/send-pending-admin-emails', async (req, res) => {
  try {
    const rawBookings = await safeScanAll('bookings', { bypassCache: true });
    const maxAgeMinutes = Number(req.body?.maxAgeMinutes) || 24 * 60;
    const maxCount = Math.min(20, Number(req.body?.maxCount) || 10);
    const retryFailed = req.body?.retryFailed !== false;
    const checkRazorpay = req.body?.checkRazorpay !== false;
    const forceRazorpayCheck = Boolean(req.body?.forceRazorpayCheck);
    const unmatchedMaxAgeMinutes = Number(req.body?.unmatchedMaxAgeMinutes) || 48 * 60;

    const realBookings = rawBookings
      .filter((b) => !isSkeletonBooking(b))
      .sort((a, b) => parseTimestampMs(b.createdAt || b.updatedAt) - parseTimestampMs(a.createdAt || a.updatedAt));

    const summary = await dispatchPendingNewBookingEmails(realBookings, {
      maxAgeMinutes,
      maxCount,
      retryFailed,
      awaitCompletion: true,
    });

    let razorpayAlerts = { checked: false, attempted: 0, sent: 0, failed: 0, results: [] };
    if (checkRazorpay) {
      try {
        const rzp = await fetchAllRecentRazorpayPayments({ bypassCache: forceRazorpayCheck, maxPages: 1 });
        if (rzp?.connected && Array.isArray(rzp.payments)) {
          const normalizedPayments = rzp.payments.map((p) => {
            const notes = p.notes && typeof p.notes === 'object' && !Array.isArray(p.notes) ? p.notes : {};
            return {
              id: p.id,
              orderId: p.order_id || '',
              amount: Number(p.amount || 0) / 100,
              status: p.status,
              method: p.method || '',
              vpa: p.vpa || '',
              bank: p.bank || '',
              wallet: p.wallet || '',
              email: p.email || notes.customerEmail || notes.customer_email || '',
              contact: p.contact || notes.customerPhone || notes.customer_phone || '',
              bookingId: notes.bookingId || notes.booking_id || '',
              serviceId: notes.serviceId || notes.service_id || '',
              customerName: notes.customerName || notes.customer_name || '',
              notes,
              createdAt: p.created_at ? new Date(p.created_at * 1000).toISOString() : null,
            };
          });
          razorpayAlerts = await dispatchUnmatchedRazorpayPaymentAlerts(rawBookings, {
            payments: normalizedPayments,
            maxAgeMinutes: unmatchedMaxAgeMinutes,
            forceCheck: forceRazorpayCheck,
            maxCount: 5,
          });
        }
      } catch (rzpErr) {
        console.warn('[UnmatchedPaymentAlert] Razorpay check warning:', rzpErr.message);
        razorpayAlerts = { checked: false, error: rzpErr.message, attempted: 0, sent: 0, failed: 0, results: [] };
      }
    }

    invalidateCache('bookings');
    res.json({
      success: summary.failed === 0 && razorpayAlerts.failed === 0,
      sender: getSenderEmail(),
      recipients: getAdminNotificationRecipients(),
      ...summary,
      razorpayAlerts,
    });
  } catch (err) {
    console.error('[AdminEmail/Flush] Error:', err.message);
    res.status(502).json({ success: false, error: err.message });
  }
});

// POST /api/v1/data/bookings/:bookingId/send-admin-email - Manually send/resend booking email to admin emails
router.post('/bookings/:bookingId/send-admin-email', async (req, res) => {
  try {
    const { bookingId } = req.params;
    const getRes = await dynamoDB.send(new GetCommand({
      TableName: 'bookings',
      Key: { bookingId },
    }));
    const booking = getRes.Item;
    if (!booking) {
      return res.status(404).json({ success: false, error: `Booking ${bookingId} not found` });
    }

    const result = await sendBookingAdminEmail(booking, { force: true });
    invalidateCache('bookings');
    res.json({
      success: true,
      message: `Booking ${bookingId} emailed to ${result.recipients.join(', ')}`,
      ...result,
    });
  } catch (err) {
    console.error('[AdminEmail/Manual] Error:', err.message);
    res.status(502).json({
      success: false,
      error: `Failed to send admin email via AWS SES: ${err.message}`,
    });
  }
});

// GET /api/v1/admin/bookings/:bookingId - Get single booking
router.get('/bookings/:bookingId', async (req, res) => {
  try {
    const result = await dynamoDB.send(new GetCommand({
      TableName: 'bookings',
      Key: { bookingId: req.params.bookingId },
    }));
    if (!result.Item) return res.status(404).json({ success: false, error: 'Booking not found' });
    const item = result.Item;
    const arrival = resolveArrivalFields(item);
    res.json({
      success: true,
      data: {
        ...item,
        bookingId: item.bookingId || item.id || req.params.bookingId,
        status: normalizeBookingStatus(item.status),
        rawStatus: item.status || 'pending',
        partnerId: normalizePartnerId(item.partnerId),
        scheduledArrivalTime: arrival.scheduledArrivalTime,
        scheduledArrivalAt: arrival.scheduledArrivalAt,
        arrivalUpdatedAt: arrival.arrivalUpdatedAt,
        arrivalUpdateCount: arrival.arrivalUpdateCount,
      },
    });
  } catch (err) {
    console.error('[Bookings] Get error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH / PUT /api/v1/data/bookings/:bookingId/status - Update booking status, partner assignment, arrival schedule, or reasons
async function handleUpdateBookingStatus(req, res) {
  try {
    const { bookingId } = req.params;
    const body = req.body || {};
    const nowIso = new Date().toISOString();
    const updatedBy = String(body.updatedBy || 'admin').trim() || 'admin';

    const existingRes = await dynamoDB.send(new GetCommand({
      TableName: 'bookings',
      Key: { bookingId },
    }));
    const existing = existingRes.Item;
    if (!existing) {
      return res.status(404).json({ success: false, error: `Booking ${bookingId} not found` });
    }

    const existingStatus = normalizeBookingStatus(existing.status);
    const existingUpdatedAt = existing.updatedAt || existing.updated_at || '';
    const existingArrival = resolveArrivalFields(existing);

    // Optimistic concurrency conflict check (HTTP 409) unless admin explicitly overrides
    if (!body.forceOverride) {
      if (body.expectedUpdatedAt && existingUpdatedAt && body.expectedUpdatedAt !== existingUpdatedAt) {
        return res.status(409).json({
          success: false,
          code: 'CONFLICT',
          error: 'This booking was modified since you opened it (e.g., claimed or updated by a partner). Refreshed latest data.',
          data: {
            ...existing,
            status: existingStatus,
            partnerId: normalizePartnerId(existing.partnerId),
            scheduledArrivalTime: existingArrival.scheduledArrivalTime,
            scheduledArrivalAt: existingArrival.scheduledArrivalAt,
            arrivalUpdatedAt: existingArrival.arrivalUpdatedAt,
            arrivalUpdateCount: existingArrival.arrivalUpdateCount,
          },
        });
      }
      if (body.expectedStatus && normalizeBookingStatus(body.expectedStatus) !== existingStatus) {
        return res.status(409).json({
          success: false,
          code: 'CONFLICT',
          error: `Status changed from "${body.expectedStatus}" to "${existingStatus}" before your update. Refreshed latest data.`,
          data: {
            ...existing,
            status: existingStatus,
            partnerId: normalizePartnerId(existing.partnerId),
            scheduledArrivalTime: existingArrival.scheduledArrivalTime,
            scheduledArrivalAt: existingArrival.scheduledArrivalAt,
            arrivalUpdatedAt: existingArrival.arrivalUpdatedAt,
            arrivalUpdateCount: existingArrival.arrivalUpdateCount,
          },
        });
      }
    }

    // Validate and normalize order-specific arrival scheduling fields
    const hasArrivalAtInput = Object.prototype.hasOwnProperty.call(body, 'scheduledArrivalAt') && String(body.scheduledArrivalAt || '').trim() !== '';
    const hasArrivalTimeInput = Object.prototype.hasOwnProperty.call(body, 'scheduledArrivalTime') && String(body.scheduledArrivalTime || '').trim() !== '';
    let nextArrivalAt = existingArrival.scheduledArrivalAt;
    let nextArrivalTime = existingArrival.scheduledArrivalTime;
    let nextArrivalAtMs = existingArrival.isoMs;
    let arrivalChanged = false;

    if (hasArrivalAtInput) {
      const parsedMs = parseTimestampMs(body.scheduledArrivalAt);
      if (!parsedMs) {
        return res.status(400).json({
          success: false,
          error: 'Invalid scheduledArrivalAt timestamp. Please provide a valid ISO date/time.',
        });
      }
      // Allow 2-minute grace window for minor client/server clock skew
      if (!body.forceOverride && parsedMs < Date.now() - 2 * 60 * 1000) {
        return res.status(400).json({
          success: false,
          error: 'Scheduled arrival time cannot be in the past. Please choose a future date and time.',
        });
      }
      nextArrivalAtMs = parsedMs;
      nextArrivalAt = new Date(parsedMs).toISOString();
      nextArrivalTime = hasArrivalTimeInput
        ? String(body.scheduledArrivalTime).trim()
        : formatScheduledArrivalLabelIst(parsedMs);
      arrivalChanged =
        nextArrivalAt !== existingArrival.scheduledArrivalAt ||
        nextArrivalTime !== existingArrival.scheduledArrivalTime;
    } else if (hasArrivalTimeInput) {
      nextArrivalTime = String(body.scheduledArrivalTime).trim();
      arrivalChanged = nextArrivalTime !== existingArrival.scheduledArrivalTime;
    }

    let nextStatus = body.status ? normalizeBookingStatus(body.status) : null;
    if (!nextStatus && (hasArrivalAtInput || hasArrivalTimeInput) && SCHEDULE_PROMOTABLE_STATUSES.has(existingStatus)) {
      nextStatus = 'scheduled';
    }

    if (nextStatus === 'scheduled' && !nextArrivalAt && !nextArrivalTime) {
      return res.status(400).json({
        success: false,
        error: 'A confirmed arrival time (scheduledArrivalAt / scheduledArrivalTime) is required when setting status to "scheduled".',
      });
    }

    if (nextStatus === 'rejected') {
      const reason = String(body.rejectionReason || body.statusReason || '').trim();
      if (!reason) {
        return res.status(400).json({
          success: false,
          error: 'A rejection reason (rejectionReason / statusReason) is required when rejecting a booking.',
        });
      }
    }

    const sets = ['updatedAt = :updatedAt', 'updatedBy = :updatedBy'];
    const names = {};
    const values = {
      ':updatedAt': nowIso,
      ':updatedBy': updatedBy,
    };

    if (nextStatus) {
      sets.push('#st = :status');
      names['#st'] = 'status';
      values[':status'] = nextStatus;

      if (nextStatus === 'accepted' && !existing.acceptedAt) {
        sets.push('acceptedAt = :acceptedAt');
        values[':acceptedAt'] = body.acceptedAt || nowIso;
      }
      if (nextStatus === 'inProgress' && !existing.jobStartedAt) {
        sets.push('jobStartedAt = :jobStartedAt');
        values[':jobStartedAt'] = body.jobStartedAt || nowIso;
      }
      if (nextStatus === 'completed') {
        const completedIso = body.completedAt || nowIso;
        sets.push('completedAt = :completedAt', 'jobCompletedAt = :completedAt');
        values[':completedAt'] = completedIso;
      }
    }

    // Never persist partnerId as null in DynamoDB — always use "UNASSIGNED"
    const finalPartnerId = Object.prototype.hasOwnProperty.call(body, 'partnerId')
      ? normalizePartnerId(body.partnerId)
      : normalizePartnerId(existing.partnerId);

    if (Object.prototype.hasOwnProperty.call(body, 'partnerId')) {
      sets.push('partnerId = :partnerId');
      values[':partnerId'] = finalPartnerId;

      if (finalPartnerId === 'UNASSIGNED') {
        sets.push('partnerName = :emptyStr', 'partnerPhone = :emptyStr', 'assignedPartnerName = :emptyStr', 'assignedPartnerPhone = :emptyStr');
        values[':emptyStr'] = '';
      } else {
        if (body.partnerName !== undefined) {
          sets.push('partnerName = :partnerName', 'assignedPartnerName = :partnerName');
          values[':partnerName'] = String(body.partnerName || '').trim();
        }
        if (body.partnerPhone !== undefined) {
          sets.push('partnerPhone = :partnerPhone', 'assignedPartnerPhone = :partnerPhone');
          values[':partnerPhone'] = String(body.partnerPhone || '').trim();
        }
      }
    } else {
      if (body.partnerName !== undefined) {
        sets.push('partnerName = :partnerName', 'assignedPartnerName = :partnerName');
        values[':partnerName'] = String(body.partnerName || '').trim();
      }
      if (body.partnerPhone !== undefined) {
        sets.push('partnerPhone = :partnerPhone', 'assignedPartnerPhone = :partnerPhone');
        values[':partnerPhone'] = String(body.partnerPhone || '').trim();
      }
    }

    // Order-specific arrival scheduling fields (never overwrites unrelated bookings; strictly monotonic counter)
    if (hasArrivalAtInput || hasArrivalTimeInput) {
      sets.push('scheduledArrivalTime = :scheduledArrivalTime');
      values[':scheduledArrivalTime'] = nextArrivalTime;
      if (hasArrivalAtInput) {
        sets.push('scheduledArrivalAt = :scheduledArrivalAt');
        values[':scheduledArrivalAt'] = nextArrivalAt;
      }
      if (arrivalChanged || existingArrival.arrivalUpdateCount === 0) {
        const clientCount = Number(body.arrivalUpdateCount);
        const nextCount = Math.max(
          existingArrival.arrivalUpdateCount + 1,
          Number.isFinite(clientCount) && clientCount > 0 ? clientCount : 1
        );
        const arrUpdatedIso = body.arrivalUpdatedAt && parseTimestampMs(body.arrivalUpdatedAt)
          ? new Date(parseTimestampMs(body.arrivalUpdatedAt)).toISOString()
          : nowIso;
        sets.push('arrivalUpdatedAt = :arrivalUpdatedAt', 'arrivalUpdateCount = :arrivalUpdateCount');
        values[':arrivalUpdatedAt'] = arrUpdatedIso;
        values[':arrivalUpdateCount'] = nextCount;
      }
    }

    // Reasons
    if (body.rejectionReason !== undefined) {
      sets.push('rejectionReason = :rejectionReason');
      values[':rejectionReason'] = String(body.rejectionReason || '').trim();
    }
    if (body.statusReason !== undefined) {
      sets.push('statusReason = :statusReason');
      values[':statusReason'] = String(body.statusReason || '').trim();
    }
    if (body.cancellationReason !== undefined) {
      sets.push('cancellationReason = :cancellationReason');
      values[':cancellationReason'] = String(body.cancellationReason || '').trim();
    }

    // Atomic DynamoDB ConditionExpression to prevent lost updates during concurrent Partner App writes
    const conditions = [];
    if (!body.forceOverride) {
      if (body.expectedUpdatedAt && existing.updatedAt) {
        conditions.push('updatedAt = :expectedUpdatedAt');
        values[':expectedUpdatedAt'] = existing.updatedAt;
      }
      if (body.expectedStatus && existing.status !== undefined) {
        names['#st'] = 'status';
        conditions.push('#st = :expectedRawStatus');
        values[':expectedRawStatus'] = existing.status;
      }
    }

    const updateParams = {
      TableName: 'bookings',
      Key: { bookingId },
      UpdateExpression: `SET ${sets.join(', ')}`,
      ExpressionAttributeValues: values,
      ReturnValues: 'ALL_NEW',
    };
    if (conditions.length > 0) {
      updateParams.ConditionExpression = conditions.join(' AND ');
    }
    if (Object.keys(names).length > 0) {
      updateParams.ExpressionAttributeNames = names;
    }

    let result;
    try {
      result = await dynamoDB.send(new UpdateCommand(updateParams));
    } catch (condErr) {
      if (condErr.name === 'ConditionalCheckFailedException') {
        const freshRes = await dynamoDB.send(new GetCommand({ TableName: 'bookings', Key: { bookingId } }));
        const fresh = freshRes.Item || existing;
        const freshArr = resolveArrivalFields(fresh);
        return res.status(409).json({
          success: false,
          code: 'CONFLICT',
          error: 'This booking was updated concurrently by another user or partner. Refreshed latest data.',
          data: {
            ...fresh,
            status: normalizeBookingStatus(fresh.status),
            partnerId: normalizePartnerId(fresh.partnerId),
            scheduledArrivalTime: freshArr.scheduledArrivalTime,
            scheduledArrivalAt: freshArr.scheduledArrivalAt,
            arrivalUpdatedAt: freshArr.arrivalUpdatedAt,
            arrivalUpdateCount: freshArr.arrivalUpdateCount,
          },
        });
      }
      throw condErr;
    }

    invalidateCache('bookings');

    // Non-blocking check for same-partner overlapping scheduled bookings (read-only warning for Admin UI)
    let overlapWarnings = [];
    if ((hasArrivalAtInput || Object.prototype.hasOwnProperty.call(body, 'partnerId')) && finalPartnerId !== 'UNASSIGNED' && nextArrivalAtMs) {
      const allBookings = await safeScanAll('bookings', { bypassCache: true });
      overlapWarnings = computePartnerScheduleOverlaps(allBookings, bookingId, finalPartnerId, nextArrivalAtMs, 60);
    }

    const updatedItem = result.Attributes || {};
    const updatedArrival = resolveArrivalFields(updatedItem);
    res.json({
      success: true,
      message: nextStatus
        ? `Booking ${bookingId} updated to ${nextStatus}`
        : `Booking ${bookingId} updated successfully`,
      overlapWarnings,
      data: {
        ...updatedItem,
        bookingId: updatedItem.bookingId || updatedItem.id || bookingId,
        status: normalizeBookingStatus(updatedItem.status),
        rawStatus: updatedItem.status || 'pending',
        partnerId: normalizePartnerId(updatedItem.partnerId),
        scheduledArrivalTime: updatedArrival.scheduledArrivalTime,
        scheduledArrivalAt: updatedArrival.scheduledArrivalAt,
        arrivalUpdatedAt: updatedArrival.arrivalUpdatedAt,
        arrivalUpdateCount: updatedArrival.arrivalUpdateCount,
      },
    });
  } catch (err) {
    console.error('[Bookings] Status Update error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
}

router.patch('/bookings/:bookingId/status', handleUpdateBookingStatus);
router.put('/bookings/:bookingId/status', handleUpdateBookingStatus);

// POST /api/v1/data/notifications/booking-confirmation - Send customer email via AWS SES + forward WhatsApp/SMS if upstream route exists
router.post('/notifications/booking-confirmation', async (req, res) => {
  const payload = req.body || {};
  const upstreamBase = (process.env.BOOKING_API_BASE_URL || 'https://c6y79zv4ng.execute-api.ap-south-1.amazonaws.com/v1').replace(/\/+$/, '');
  const targetUrl = `${upstreamBase}/notifications/booking-confirmation`;
  const delivery = {};
  let emailSent = false;
  let emailError = '';

  // 1. Send customer confirmation email directly via AWS SES (works even when c6y79zv4ng route isn't deployed)
  const customerEmail = String(payload.customerEmail || payload.email || '').trim();
  if (isValidEmail(customerEmail)) {
    try {
      const emailRes = await sendCustomerBookingConfirmationEmail(payload, { isResend: true });
      delivery.email = { status: 'sent', recipient: emailRes.recipient, messageId: emailRes.messageId };
      emailSent = true;
    } catch (sesErr) {
      emailError = sesErr.message || 'SES email send failed';
      delivery.email = { status: 'failed', recipient: customerEmail, error: emailError };
    }
  } else {
    delivery.email = { status: 'skipped', reason: 'No valid customerEmail on booking' };
  }

  // 2. Also attempt upstream Customer/Booking Lambda for WhatsApp/SMS if deployed
  let upstreamOk = false;
  let upstreamStatus = null;
  let upstreamError = '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const upstreamRes = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      upstreamStatus = upstreamRes.status;
      const text = await upstreamRes.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) {}
      if (upstreamRes.ok) {
        upstreamOk = true;
        delivery.whatsapp_sms = { status: 'sent', details: json || text };
      } else {
        upstreamError = json?.message || json?.error || `HTTP ${upstreamRes.status}`;
        delivery.whatsapp_sms = {
          status: upstreamRes.status === 403 || upstreamRes.status === 404 ? 'route_not_deployed' : 'failed',
          httpStatus: upstreamRes.status,
          error: upstreamError,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    upstreamError = err.message;
    delivery.whatsapp_sms = { status: 'unreachable', error: err.message };
  }

  if (emailSent || upstreamOk) {
    return res.status(200).json({
      success: true,
      message: emailSent && upstreamOk
        ? `Confirmation sent to ${customerEmail} (email + WhatsApp/SMS).`
        : emailSent
        ? `Confirmation email sent to ${customerEmail} via AWS SES (WhatsApp/SMS route not deployed on booking API yet).`
        : 'Confirmation dispatched via booking notification API.',
      delivery,
    });
  }

  return res.status(emailError ? 502 : (upstreamStatus || 502)).json({
    success: false,
    error: emailError
      ? `Customer email failed via AWS SES: ${emailError}`
      : upstreamError
      ? `Notification route (${targetUrl}) is not deployed or failed: ${upstreamError}`
      : 'No valid customer email address and notification API is unavailable.',
    delivery,
  });
});

// ─── PARTNER LOCATIONS ────────────────────────────────────────────────────────

// GET /api/v1/admin/partner-locations - List all partner locations
router.get('/partner-locations', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'PartnerLocations' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.error('[PartnerLocations] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── PARTNER SCHEDULES ────────────────────────────────────────────────────────

// GET /api/v1/admin/partner-schedules - List all partner schedules
router.get('/partner-schedules', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'PartnerSchedules' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.error('[PartnerSchedules] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/partner-schedules/:partnerId - Get schedules for one partner
router.get('/partner-schedules/:partnerId', async (req, res) => {
  try {
    const result = await dynamoDB.send(new QueryCommand({
      TableName: 'PartnerSchedules',
      KeyConditionExpression: 'partnerId = :pid',
      ExpressionAttributeValues: { ':pid': req.params.partnerId },
    }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.error('[PartnerSchedules] Query error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── SERVICES ─────────────────────────────────────────────────────────────────

const DEFAULT_CORE_SERVICES = [
  {
    serviceId: 'SVC-006',
    category: 'Overhead Water Tank Cleaning',
    categoryName: 'Overhead Water Tank Cleaning',
    displayName: 'Tank Cleaning',
    price: '2499',
    pricingTiers: 'Up to 2,000L: ₹2,499 | 2K–5K L: ₹3,499 | Above 5K L: ₹4,449',
    status: 'active',
    description: 'Safe, certified rooftop water tank draining, pressure scrubbing, and potable-grade disinfection.'
  },
  {
    serviceId: 'SVC-007',
    category: 'Sump Cleaning',
    categoryName: 'Sump Cleaning',
    displayName: 'Sump Cleaning',
    price: '2999',
    pricingTiers: 'Up to 5,000L: ₹2,999 | 5K–10K L: ₹3,999 | 10K–15K L: ₹4,999 | Above 15K L: Custom',
    status: 'active',
    description: 'Complete underground sump draining, high-pressure jet wash, sludge removal, and eco-safe sanitisation.'
  }
];

// GET /api/v1/admin/services - List all services (ensuring Sump & Tank Cleaning are always present)
router.get('/services', async (req, res) => {
  try {
    const bypassCache = req.query.refresh === 'true';
    const items = await safeScanAll('Services', { bypassCache });
    const existingIds = new Set(items.map(s => (s.serviceId || '').toUpperCase()));
    const existingCats = new Set(items.map(s => (s.category || s.categoryName || '').toLowerCase()));

    const merged = [...items];
    for (const def of DEFAULT_CORE_SERVICES) {
      if (!existingIds.has(def.serviceId) && !existingCats.has(def.category.toLowerCase())) {
        merged.push(def);
      }
    }

    res.json({ success: true, count: merged.length, data: merged });
  } catch (err) {
    console.error('[Services] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── FEEDBACKS ────────────────────────────────────────────────────────────────

// GET /api/v1/admin/feedbacks - List all feedbacks
router.get('/feedbacks', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'Feedbacks' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.error('[Feedbacks] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── COUPONS ──────────────────────────────────────────────────────────────────

// GET /api/v1/admin/coupons - List all coupons
router.get('/coupons', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'Coupons' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.error('[Coupons] Scan error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/admin/coupons - Create a new coupon
router.post('/coupons', async (req, res) => {
  try {
    const newCoupon = {
      couponId: req.body.couponId || `COUPON-${Math.random().toString(36).substr(2, 6).toUpperCase()}`,
      ...req.body,
      createdAt: new Date().toISOString()
    };
    
    await dynamoDB.send(new PutCommand({
      TableName: 'Coupons',
      Item: newCoupon
    }));
    
    res.json({ success: true, data: newCoupon });
  } catch (err) {
    console.error('[Coupons] POST error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/admin/coupons/:couponId - Delete a coupon
router.delete('/coupons/:couponId', async (req, res) => {
  try {
    await dynamoDB.send(new DeleteCommand({
      TableName: 'Coupons',
      Key: { couponId: req.params.couponId }
    }));
    res.json({ success: true, message: 'Coupon deleted successfully' });
  } catch (err) {
    console.error('[Coupons] DELETE error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── NOTIFICATIONS ───────────────────────────────────────────────────────────
const { broadcastNotification } = require('../utils/fcm');

// POST /api/v1/admin/notifications/broadcast - Send custom push notification or broadcast a coupon
router.post('/notifications/broadcast', async (req, res) => {
  try {
    const { title, body } = req.body;
    if (!title || !body) {
      return res.status(400).json({ success: false, error: 'Title and body are required' });
    }

    const result = await broadcastNotification(title, body);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[Notifications] Broadcast error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/notifications/scheduled - List all scheduled notifications
router.get('/notifications/scheduled', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'ScheduledNotifications' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.warn('[ScheduledNotifications] Table scan failed. Returning empty list.', err.message);
    res.json({ success: true, count: 0, data: [] });
  }
});

// POST /api/v1/admin/notifications/scheduled - Schedule a notification
router.post('/notifications/scheduled', async (req, res) => {
  try {
    const { title, body, sendAt } = req.body;
    if (!title || !body || !sendAt) {
      return res.status(400).json({ success: false, error: 'Title, body, and sendAt timestamp are required' });
    }

    const newNotification = {
      notificationId: `SCHED-${Math.random().toString(36).substr(2, 9).toUpperCase()}`,
      title,
      body,
      sendAt,
      status: 'pending',
      createdAt: new Date().toISOString()
    };

    await dynamoDB.send(new PutCommand({
      TableName: 'ScheduledNotifications',
      Item: newNotification
    }));

    res.json({ success: true, data: newNotification });
  } catch (err) {
    console.error('[ScheduledNotifications] POST error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/admin/notifications/scheduled/:id - Delete/cancel a scheduled notification
router.delete('/notifications/scheduled/:id', async (req, res) => {
  try {
    await dynamoDB.send(new DeleteCommand({
      TableName: 'ScheduledNotifications',
      Key: { notificationId: req.params.id }
    }));
    res.json({ success: true, message: 'Scheduled notification deleted successfully' });
  } catch (err) {
    console.error('[ScheduledNotifications] DELETE error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── AUDIT LOGS ───────────────────────────────────────────────────────────────

// GET /api/v1/admin/audit-logs - List all audit logs
router.get('/audit-logs', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'AuditLogs' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.warn('[AuditLogs] Table might not exist yet or scan failed. Falling back to empty array.', err.message);
    // Since the user might not have created this table yet, we fail gracefully.
    res.json({ success: true, count: 0, data: [] });
  }
});

// ─── SYSTEM SETTINGS ──────────────────────────────────────────────────────────

// GET /api/v1/admin/webhooks - List all webhooks
router.get('/webhooks', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'Webhooks' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.warn('[Webhooks] Table might not exist yet or scan failed.', err.message);
    res.json({ success: true, count: 0, data: [] });
  }
});

// POST /api/v1/admin/webhooks - Create a new webhook or API key
router.post('/webhooks', async (req, res) => {
  try {
    const newWebhook = {
      webhookId: req.body.webhookId || Math.random().toString(36).substr(2, 9),
      ...req.body,
      timestamp: new Date().toISOString()
    };
    
    await dynamoDB.send(new PutCommand({
      TableName: 'Webhooks',
      Item: newWebhook
    }));
    
    res.json({ success: true, data: newWebhook });
  } catch (err) {
    console.error('[Webhooks] POST error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/admin/webhooks/:webhookId - Delete a webhook or API key
router.delete('/webhooks/:webhookId', async (req, res) => {
  try {
    await dynamoDB.send(new DeleteCommand({
      TableName: 'Webhooks',
      Key: { webhookId: req.params.webhookId }
    }));
    res.json({ success: true, message: 'Webhook deleted successfully' });
  } catch (err) {
    console.error('[Webhooks] DELETE error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/admin/system-alerts - List all system alerts (security/perf)
router.get('/system-alerts', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'SystemAlerts' }));
    res.json({ success: true, count: result.Count, data: result.Items });
  } catch (err) {
    console.warn('[SystemAlerts] Table might not exist yet or scan failed.', err.message);
    res.json({ success: true, count: 0, data: [] });
  }
});

// ─── VERIFICATION CODES ───────────────────────────────────────────────────────

// POST /api/v1/data/verification-codes - Generate a new verification code (valid for 30 minutes)
router.post('/verification-codes', async (req, res) => {
  try {
    const { category } = req.body;
    
    if (!category) {
      return res.status(400).json({ success: false, error: 'Category is required' });
    }
    
    // Generate 6-char random alphanumeric code
    const code = Math.random().toString(36).substring(2, 8).toUpperCase();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 60 * 1000).toISOString(); // 30 mins
    const ttl = Math.floor(now.getTime() / 1000) + (30 * 60); // 30 mins DynamoDB TTL in seconds
    
    const newCode = {
      code,
      category,
      status: 'active',
      createdAt: now.toISOString(),
      expiresAt,
      ttl,
      usedBy: null
    };
    
    await dynamoDB.send(new PutCommand({
      TableName: 'VerificationCodes',
      Item: newCode
    }));
    
    res.json({ success: true, data: newCode });
  } catch (err) {
    console.error('[VerificationCodes] Generate error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/v1/data/verification-codes - List active verification codes (auto-purges expired & used codes)
router.get('/verification-codes', async (req, res) => {
  try {
    const result = await dynamoDB.send(new ScanCommand({ TableName: 'VerificationCodes' }));
    const allCodes = result.Items || [];
    const now = new Date();
    const thirtyMinsAgo = new Date(now.getTime() - 30 * 60 * 1000);

    const activeCodes = [];
    const deletePromises = [];

    for (const item of allCodes) {
      const isUsed = item.status === 'used';
      const createdDate = item.createdAt ? new Date(item.createdAt) : new Date(0);
      const expiryDate = item.expiresAt ? new Date(item.expiresAt) : new Date(createdDate.getTime() + 30 * 60 * 1000);
      const isExpired = expiryDate < now || createdDate < thirtyMinsAgo;

      if (isUsed || isExpired) {
        // Auto-delete used or expired code from DynamoDB
        deletePromises.push(
          dynamoDB.send(new DeleteCommand({
            TableName: 'VerificationCodes',
            Key: { code: item.code }
          })).catch(delErr => console.warn(`[VerificationCodes] Auto-purge failed for ${item.code}:`, delErr.message))
        );
      } else {
        activeCodes.push({
          ...item,
          expiresAt: expiryDate.toISOString(),
          remainingMinutes: Math.max(0, Math.ceil((expiryDate.getTime() - now.getTime()) / (60 * 1000)))
        });
      }
    }

    // Execute background deletions without blocking response
    if (deletePromises.length > 0) {
      Promise.allSettled(deletePromises).then(() => {
        console.log(`[VerificationCodes] Purged ${deletePromises.length} expired/used codes from DynamoDB.`);
      });
    }

    res.json({ success: true, count: activeCodes.length, data: activeCodes });
  } catch (err) {
    console.error('[VerificationCodes] List error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Helper: Normalize category strings to prevent mismatches
function normalizeServiceCategory(cat) {
  if (!cat) return '';
  const s = cat.toString().toLowerCase().trim();
  if (s.includes('sump')) return 'Sump Cleaning';
  if ((s.includes('tank') || s.includes('svc-006')) && !s.includes('fuel')) return 'Overhead Water Tank Cleaning';
  if (s.includes('vehicle') || s.includes('car') || s.includes('bike') || s.includes('svc-002')) return 'Vehicle Cleaning';
  if (s.includes('house') || s.includes('home') || s.includes('svc-001')) return 'House Cleaning';
  if (s.includes('scrap') || s.includes('recycl') || s.includes('svc-005')) return 'Scrap and Recycling';
  return cat.toString().trim();
}

function isCategoryCompatible(codeCategoryNorm, requestedCategoryNorm) {
  if (codeCategoryNorm === requestedCategoryNorm) return true;
  const scrapAndTankSump = new Set(['Scrap and Recycling', 'Overhead Water Tank Cleaning', 'Sump Cleaning']);
  if (scrapAndTankSump.has(codeCategoryNorm) && scrapAndTankSump.has(requestedCategoryNorm)) {
    return true;
  }
  return false;
}

// POST /api/v1/data/verification-codes/validate - Validate a verification code (deleted immediately upon use)
router.post('/verification-codes/validate', async (req, res) => {
  try {
    const { code, category, partnerId } = req.body;
    
    if (!code || !category) {
      return res.status(400).json({ success: false, error: 'Code and category are required' });
    }
    
    const formattedCode = code.toString().trim().toUpperCase();
    
    const result = await dynamoDB.send(new GetCommand({
      TableName: 'VerificationCodes',
      Key: { code: formattedCode }
    }));
    
    const record = result.Item;
    
    if (!record) {
      return res.status(404).json({ success: false, error: 'Invalid or expired verification code' });
    }
    
    const now = new Date();
    const createdDate = record.createdAt ? new Date(record.createdAt) : new Date(0);
    const expiryDate = record.expiresAt ? new Date(record.expiresAt) : new Date(createdDate.getTime() + 30 * 60 * 1000);
    
    // Check if code has expired (30 mins)
    if (expiryDate < now || (now.getTime() - createdDate.getTime()) > (30 * 60 * 1000)) {
      // Auto-delete expired code
      await dynamoDB.send(new DeleteCommand({
        TableName: 'VerificationCodes',
        Key: { code: record.code }
      })).catch(() => {});
      return res.status(400).json({ success: false, error: 'Verification code has expired (30-minute validity exceeded)' });
    }
    
    const codeCategoryNorm = normalizeServiceCategory(record.category || record.serviceScope);
    const requestedCategoryNorm = normalizeServiceCategory(category);

    if (!isCategoryCompatible(codeCategoryNorm, requestedCategoryNorm)) {
      return res.status(400).json({
        success: false,
        error: `This code is scoped for ${codeCategoryNorm}, but partner category is ${requestedCategoryNorm}`
      });
    }
    
    if (record.status !== 'active' && record.isRedeemed === true) {
      // Auto-delete inactive/used code
      await dynamoDB.send(new DeleteCommand({
        TableName: 'VerificationCodes',
        Key: { code: record.code }
      })).catch(() => {});
      return res.status(400).json({ success: false, error: 'This verification code has already been used or expired' });
    }
    
    // Promote partner status in DynamoDB if partnerId or targetUserId is provided
    const targetUserId = partnerId || record.targetUserId || record.partnerId;
    if (targetUserId) {
      for (const table of ['Partners', 'BlinkLean_Partners']) {
        try {
          await dynamoDB.send(new UpdateCommand({
            TableName: table,
            Key: { id: targetUserId },
            UpdateExpression: 'SET #status = :active, kycStatus = :approved, isLocked = :unlocked, verificationStatus = :verified, updatedAt = :ts',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: {
              ':active': 'active',
              ':approved': 'approved',
              ':unlocked': false,
              ':verified': 'VERIFIED',
              ':ts': new Date().toISOString()
            }
          }));
          console.log(`[VerificationCodes] Auto-promoted partner ${targetUserId} to ACTIVE in ${table}`);
        } catch (err) {
          console.warn(`[VerificationCodes] Could not promote partner in ${table}:`, err.message);
        }
      }
    }

    // Delete immediately once used from DynamoDB table
    await dynamoDB.send(new DeleteCommand({
      TableName: 'VerificationCodes',
      Key: { code: record.code }
    }));
    
    console.log(`[VerificationCodes] Code ${record.code} successfully validated and deleted from database.`);
    
    res.json({ success: true, message: 'Verification successful. Code consumed and partner activated.' });
  } catch (err) {
    console.error('[VerificationCodes] Validate error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/data/verification-codes/:code - Manually delete a verification code
router.delete('/verification-codes/:code', async (req, res) => {
  try {
    const { code } = req.params;
    if (!code) {
      return res.status(400).json({ success: false, error: 'Code parameter is required' });
    }

    const formattedCode = code.toString().trim().toUpperCase();
    await dynamoDB.send(new DeleteCommand({
      TableName: 'VerificationCodes',
      Key: { code: formattedCode }
    }));

    console.log(`[VerificationCodes] Manually deleted code ${formattedCode}`);
    res.json({ success: true, message: `Verification code ${formattedCode} deleted successfully` });
  } catch (err) {
    console.error('[VerificationCodes] Delete error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── RAZORPAY LIVE VERIFICATION & REAL MONEY SUMMARY ─────────────────────────

const RAZORPAY_CACHE_TTL_MS = 30 * 1000;

function getRazorpayCredentials() {
  let keyId = process.env.RAZORPAY_KEY_ID || '';
  let keySecret = process.env.RAZORPAY_KEY_SECRET || '';

  if ((!keyId || !keySecret) && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
    try {
      const fs = require('fs');
      const path = require('path');
      const dotenv = require('dotenv');
      const envPath = path.resolve(__dirname, '../.env');
      if (fs.existsSync(envPath)) {
        const parsed = dotenv.parse(fs.readFileSync(envPath));
        keyId = keyId || parsed.RAZORPAY_KEY_ID || '';
        keySecret = keySecret || parsed.RAZORPAY_KEY_SECRET || '';
      }
    } catch (_) {
      // ignore
    }
  }
  return { keyId: keyId.trim(), keySecret: keySecret.trim() };
}

async function fetchRazorpayJson(pathWithQuery, { keyId, keySecret }) {
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const resp = await fetch(`https://api.razorpay.com/v1${pathWithQuery}`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: controller.signal,
    });
    const text = await resp.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_) {}
    if (!resp.ok) {
      throw new Error(json?.error?.description || `Razorpay HTTP ${resp.status}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllRecentRazorpayPayments({ bypassCache = false, maxPages = 5 } = {}) {
  if (!bypassCache) {
    const cached = scanCache.get('__razorpay_payments__');
    if (cached && Date.now() - cached.ts < RAZORPAY_CACHE_TTL_MS) {
      return cached.items;
    }
  }

  const creds = getRazorpayCredentials();
  if (!creds.keyId || !creds.keySecret) {
    return { connected: false, mode: 'UNCONFIGURED', payments: [] };
  }

  const allItems = [];
  for (let page = 0; page < maxPages; page++) {
    const skip = page * 100;
    const data = await fetchRazorpayJson(`/payments?count=100&skip=${skip}`, creds);
    const items = data.items || [];
    allItems.push(...items);
    if (items.length < 100) break;
  }

  const mode = creds.keyId.startsWith('rzp_live_') ? 'LIVE' : 'TEST';
  const result = { connected: true, mode, payments: allItems };
  scanCache.set('__razorpay_payments__', { ts: Date.now(), items: result });
  return result;
}

// GET /api/v1/data/razorpay/summary - Live Razorpay real-money totals & payment verification map
router.get('/razorpay/summary', async (req, res) => {
  try {
    const bypassCache = req.query.refresh === 'true';
    const rzp = await fetchAllRecentRazorpayPayments({ bypassCache });

    if (!rzp.connected) {
      return res.json({
        success: true,
        connected: false,
        mode: 'UNCONFIGURED',
        realCapturedAmount: 0,
        capturedCount: 0,
        refundedAmount: 0,
        refundedCount: 0,
        failedCount: 0,
        authorizedCount: 0,
        payments: [],
        verifiedByPaymentId: {},
      });
    }

    let realCapturedAmount = 0;
    let capturedCount = 0;
    let refundedAmount = 0;
    let refundedCount = 0;
    let failedCount = 0;
    let authorizedCount = 0;
    const verifiedByPaymentId = {};

    const normalizedPayments = rzp.payments.map((p) => {
      const amountInr = Number(p.amount || 0) / 100;
      const refundedInr = Number(p.amount_refunded || 0) / 100;
      const status = (p.status || '').toLowerCase();
      const isCaptured = status === 'captured';
      const isRefunded = status === 'refunded' || refundedInr > 0;

      if (isCaptured) {
        realCapturedAmount += Math.max(0, amountInr - refundedInr);
        capturedCount += 1;
      }
      if (isRefunded) {
        refundedAmount += refundedInr || amountInr;
        refundedCount += 1;
      }
      if (status === 'failed') failedCount += 1;
      if (status === 'authorized') authorizedCount += 1;

      const createdAtIso = p.created_at ? new Date(p.created_at * 1000).toISOString() : null;
      const entry = {
        id: p.id,
        orderId: p.order_id || '',
        amount: amountInr,
        amountRefunded: refundedInr,
        netAmount: isCaptured ? Math.max(0, amountInr - refundedInr) : 0,
        currency: p.currency || 'INR',
        status: p.status,
        captured: Boolean(p.captured),
        method: p.method || '',
        vpa: p.vpa || '',
        bank: p.bank || '',
        wallet: p.wallet || '',
        email: p.email || '',
        contact: p.contact || '',
        fee: Number(p.fee || 0) / 100,
        tax: Number(p.tax || 0) / 100,
        createdAt: createdAtIso,
      };
      verifiedByPaymentId[p.id] = entry;
      return entry;
    });

    res.json({
      success: true,
      connected: true,
      mode: rzp.mode,
      realCapturedAmount: Math.round(realCapturedAmount * 100) / 100,
      capturedCount,
      refundedAmount: Math.round(refundedAmount * 100) / 100,
      refundedCount,
      failedCount,
      authorizedCount,
      totalFetched: normalizedPayments.length,
      payments: normalizedPayments.slice(0, 150),
      verifiedByPaymentId,
    });
  } catch (err) {
    console.error('[Razorpay Summary] Error:', err.message);
    res.status(500).json({ success: false, connected: false, error: err.message });
  }
});

// GET /api/v1/data/razorpay/verify/:paymentId - Live-verify a single Razorpay payment ID
router.get('/razorpay/verify/:paymentId', async (req, res) => {
  try {
    const { paymentId } = req.params;
    const creds = getRazorpayCredentials();
    if (!creds.keyId || !creds.keySecret) {
      return res.status(400).json({ success: false, connected: false, error: 'Razorpay API keys are not configured' });
    }
    const p = await fetchRazorpayJson(`/payments/${encodeURIComponent(paymentId)}`, creds);
    const amountInr = Number(p.amount || 0) / 100;
    const refundedInr = Number(p.amount_refunded || 0) / 100;
    res.json({
      success: true,
      connected: true,
      mode: creds.keyId.startsWith('rzp_live_') ? 'LIVE' : 'TEST',
      data: {
        id: p.id,
        orderId: p.order_id || '',
        amount: amountInr,
        amountRefunded: refundedInr,
        netAmount: p.status === 'captured' ? Math.max(0, amountInr - refundedInr) : 0,
        status: p.status,
        captured: Boolean(p.captured),
        method: p.method || '',
        vpa: p.vpa || '',
        contact: p.contact || '',
        email: p.email || '',
        createdAt: p.created_at ? new Date(p.created_at * 1000).toISOString() : null,
      },
    });
  } catch (err) {
    console.error('[Razorpay Verify] Error:', err.message);
    res.status(502).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/data/users/:userId - Remove fake/test customer from admin directory (DynamoDB + Cognito/tombstone)
router.delete('/users/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId) return res.status(400).json({ success: false, error: 'userId is required' });

    await dynamoDB.send(new DeleteCommand({
      TableName: 'Users',
      Key: { userId },
    }));

    // Check if user exists in Customer App Cognito; try AdminDeleteUser, fallback to tombstone if read-only IAM
    let cognitoDeleted = false;
    try {
      const cognitoMap = await fetchCognitoUsersMap(CUSTOMER_COGNITO_USER_POOL_ID);
      const cUser = cognitoMap.get(userId);
      if (cUser) {
        try {
          await cognitoClient.send(new AdminDeleteUserCommand({
            UserPoolId: CUSTOMER_COGNITO_USER_POOL_ID,
            Username: cUser.username || userId,
          }));
          cognitoDeleted = true;
        } catch (cognitoErr) {
          console.warn('[Users/Delete] Cognito delete fallback to tombstone:', cognitoErr.message);
          await dynamoDB.send(new PutCommand({
            TableName: 'Users',
            Item: { userId, isDeleted: true, deletedAt: new Date().toISOString() },
          }));
        }
      }
    } catch (_) {
      // ignore cognito check failure
    }

    invalidateCache('Users', `__cognito_users__:${CUSTOMER_COGNITO_USER_POOL_ID}`);
    res.json({ success: true, cognitoDeleted, message: `User ${userId} deleted cleanly` });
  } catch (err) {
    console.error('[Users/Delete] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/data/partners/:id - Remove fake/test partner from admin directory
router.delete('/partners/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ success: false, error: 'Partner id is required' });

    await Promise.allSettled([
      dynamoDB.send(new DeleteCommand({ TableName: 'Partners', Key: { id } })),
      dynamoDB.send(new DeleteCommand({ TableName: 'PartnerEarnings', Key: { parterId: id } })),
    ]);

    try {
      const cognitoMap = await fetchCognitoUsersMap(PARTNER_COGNITO_USER_POOL_ID);
      const cPartner = cognitoMap.get(id);
      if (cPartner) {
        try {
          await cognitoClient.send(new AdminDeleteUserCommand({
            UserPoolId: PARTNER_COGNITO_USER_POOL_ID,
            Username: cPartner.username || id,
          }));
        } catch (cognitoErr) {
          console.warn('[Partners/Delete] Cognito delete fallback to tombstone:', cognitoErr.message);
          await dynamoDB.send(new PutCommand({
            TableName: 'Partners',
            Item: { id, isDeleted: true, deletedAt: new Date().toISOString() },
          }));
        }
      }
    } catch (_) {
      // ignore
    }

    invalidateCache('Partners', 'PartnerEarnings', `__cognito_users__:${PARTNER_COGNITO_USER_POOL_ID}`);
    res.json({ success: true, message: `Partner ${id} deleted cleanly` });
  } catch (err) {
    console.error('[Partners/Delete] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/v1/data/bookings/:bookingId - Delete a test/fake booking
router.delete('/bookings/:bookingId', async (req, res) => {
  try {
    const { bookingId } = req.params;
    if (!bookingId) return res.status(400).json({ success: false, error: 'bookingId is required' });

    await dynamoDB.send(new DeleteCommand({
      TableName: 'bookings',
      Key: { bookingId },
    }));

    invalidateCache('bookings');
    res.json({ success: true, message: `Booking ${bookingId} deleted cleanly` });
  } catch (err) {
    console.error('[Bookings/Delete] Error:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
