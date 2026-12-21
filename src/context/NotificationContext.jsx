import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import Toast from '../components/ui/Toast';
import { extractBookingAlertEvents } from '../utils/bookingWorkflow';

const NotificationContext = createContext(null);

const SEEN_KEYS_STORAGE = 'bl_seen_booking_alert_keys_v1';
const READ_KEYS_STORAGE = 'bl_read_booking_alert_keys_v1';

function loadKeySet(storageKey) {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.slice(-500)) : new Set();
  } catch {
    return new Set();
  }
}

function saveKeySet(storageKey, set) {
  try {
    const arr = Array.from(set).slice(-500);
    sessionStorage.setItem(storageKey, JSON.stringify(arr));
  } catch {
    // ignore storage quota errors
  }
}

// Global mutable callback to permit notification triggers from non-React environments
let globalShowNotification = null;

/**
 * Fires a global notification toast outside React contexts (e.g. within Axios Interceptors).
 * @param {string} message - Message body content.
 * @param {'success'|'warning'|'error'|'info'} type - Toast alert category.
 */
export const triggerGlobalNotification = (message, type = 'info') => {
  if (globalShowNotification) {
    globalShowNotification(message, type);
  } else {
    console.warn('[NotificationContext] Global notification triggered before provider initialization:', { message, type });
  }
};

export const NotificationProvider = ({ children }) => {
  const [notifications, setNotifications] = useState([]);
  const [bookingAlerts, setBookingAlerts] = useState([]);
  const [readAlertKeys, setReadAlertKeys] = useState(() => loadKeySet(READ_KEYS_STORAGE));
  const seenKeysRef = useRef(loadKeySet(SEEN_KEYS_STORAGE));
  const hasInitializedRef = useRef(false);

  const showNotification = useCallback((message, type = 'info') => {
    const id = Date.now() + Math.random().toString(36).substring(2, 9);
    setNotifications((prev) => [...prev.slice(-4), { id, message, type }]);
  }, []);

  const removeNotification = useCallback((id) => {
    setNotifications((prev) => prev.filter((notif) => notif.id !== id));
  }, []);

  /**
   * Ingest a normalized bookings snapshot and emit deduplicated in-app toast alerts
   * and notification bell entries tracked by bookingId + updatedAt + arrivalUpdateCount.
   */
  const ingestBookingSnapshot = useCallback((bookings = [], { silentInitial = true } = {}) => {
    if (!Array.isArray(bookings)) return;
    const events = extractBookingAlertEvents(bookings);
    setBookingAlerts(events.slice(0, 50));

    const seen = seenKeysRef.current;
    const newlyDiscovered = [];
    for (const ev of events) {
      if (!seen.has(ev.key)) {
        seen.add(ev.key);
        newlyDiscovered.push(ev);
      }
    }

    if (newlyDiscovered.length > 0) {
      saveKeySet(SEEN_KEYS_STORAGE, seen);
    }

    const shouldToast = hasInitializedRef.current || !silentInitial;
    hasInitializedRef.current = true;

    if (shouldToast && newlyDiscovered.length > 0) {
      if (newlyDiscovered.length <= 3) {
        for (const ev of newlyDiscovered) {
          showNotification(`${ev.title}: ${ev.message}`, ev.severity);
        }
      } else {
        const first = newlyDiscovered[0];
        showNotification(
          `${newlyDiscovered.length} new booking updates (latest: ${first.title} — ${first.bookingId})`,
          first.severity
        );
      }
    }
  }, [showNotification]);

  const markAlertRead = useCallback((alertKey) => {
    setReadAlertKeys((prev) => {
      const next = new Set(prev);
      next.add(alertKey);
      saveKeySet(READ_KEYS_STORAGE, next);
      return next;
    });
  }, []);

  const markAllAlertsRead = useCallback(() => {
    setReadAlertKeys((prev) => {
      const next = new Set(prev);
      for (const a of bookingAlerts) {
        next.add(a.key);
      }
      saveKeySet(READ_KEYS_STORAGE, next);
      return next;
    });
  }, [bookingAlerts]);

  const unreadAlertCount = bookingAlerts.reduce(
    (count, alert) => count + (readAlertKeys.has(alert.key) ? 0 : 1),
    0
  );

  // Sync React showNotification method with the global trigger
  useEffect(() => {
    globalShowNotification = showNotification;
    return () => {
      globalShowNotification = null;
    };
  }, [showNotification]);

  return (
    <NotificationContext.Provider
      value={{
        showNotification,
        bookingAlerts,
        unreadAlertCount,
        readAlertKeys,
        ingestBookingSnapshot,
        markAlertRead,
        markAllAlertsRead,
      }}
    >
      {children}
      {/* Toast container overlay fixed to the viewport top-right */}
      <div className="fixed top-5 right-5 z-[60] flex flex-col gap-3 max-w-sm w-full pointer-events-auto">
        {notifications.map((notif) => (
          <Toast
            key={notif.id}
            message={notif.message}
            type={notif.type}
            onClose={() => removeNotification(notif.id)}
          />
        ))}
      </div>
    </NotificationContext.Provider>
  );
};

export const useNotification = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotification must be used within a NotificationProvider');
  }
  return context;
};
