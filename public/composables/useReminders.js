import { ref, computed, watch } from "vue";
import { useNotes } from "./useNotes.js";
import { usePushNotifications } from "./usePushNotifications.js";

const { notes, loading, markReminderDone, dismissReminder } = useNotes();
const { registerPush } = usePushNotifications();

const activeBanners = ref([]);
const notifiedNoteIds = new Set();
const notificationPermission = ref(
  typeof Notification !== "undefined" ? Notification.permission : "default"
);

const CHECK_INTERVAL_MS = 30_000;

// Ticks on every reminder check, so computeds that compare against the current
// time (dueNoteCount) re-evaluate as reminders fall due. Reading Date.now()
// inside such a computed doesn't work: Vue can't track it, so the value would
// only refresh when notes.value happened to change.
const nowTick = ref(Date.now());

function toMs(ts) {
  if (!ts) return null;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (ts instanceof Date) return ts.getTime();
  return null;
}

function checkDueReminders() {
  const now = Date.now();
  for (const note of notes.value) {
    if (!note._isOwner) continue;
    if (note.trashedAt) continue;
    const due = toMs(note.reminderAt);
    if (!due) continue;
    if (note.reminderDone) continue;
    if (note.reminderDismissed) continue;
    if (due > now) continue;
    if (notifiedNoteIds.has(note.id)) continue;

    notifiedNoteIds.add(note.id);

    if (!activeBanners.value.find(b => b.id === note.id)) {
      activeBanners.value.push({
        id: note.id,
        title: note.title || "(untitled note)"
      });
    }

    if (typeof Notification !== "undefined" &&
        Notification.permission === "granted" &&
        document.visibilityState !== "visible") {
      try {
        new Notification("Ribuim Reminder", {
          body: note.title || "Checklist reminder",
          tag: "ribuim-" + note.id
        });
      } catch (err) {
        console.warn("Notification failed:", err);
      }
    }
  }
}

watch(notes, (current) => {
  const currentIds = new Set(current.map(n => n.id));
  for (const id of [...notifiedNoteIds]) {
    if (!currentIds.has(id)) notifiedNoteIds.delete(id);
  }
  for (const note of current) {
    const due = toMs(note.reminderAt);
    if (!due || note.reminderDone || note.reminderDismissed || note.trashedAt || due > Date.now()) {
      if (notifiedNoteIds.has(note.id)) {
        notifiedNoteIds.delete(note.id);
      }
    }
  }
  // A banner is valid only while the note still has a currently-due
  // reminder. Mirror the conditions in checkDueReminders so that, e.g.,
  // marking a recurring reminder Done on another device (which advances
  // reminderAt to a future occurrence) clears the banner here too.
  activeBanners.value = activeBanners.value.filter(b => {
    const note = current.find(n => n.id === b.id);
    if (!note) return false;
    if (!note._isOwner) return false;
    if (note.trashedAt) return false;
    if (note.reminderDone) return false;
    if (note.reminderDismissed) return false;
    const due = toMs(note.reminderAt);
    if (!due || due > Date.now()) return false;
    return true;
  });

  checkDueReminders();
}, { deep: true });

setInterval(() => {
  nowTick.value = Date.now();
  checkDueReminders();
}, CHECK_INTERVAL_MS);

// ---------- Shared note notifications ----------

const knownSharedIds = new Set();
let sharedInitialized = false;

// `notes` fills in stages on startup (owned and shared notes arrive from
// separate listeners), so take the baseline only once both have loaded.
// Taking it earlier made every already-shared note look new, re-notifying
// about all of them on each page load. Trashed notes stay in the baseline so
// trashing and restoring a shared note doesn't announce it again.
watch([notes, loading], ([current, isLoading]) => {
  if (isLoading) {
    // (Re)subscribing, e.g. after signing in as another user: start over.
    knownSharedIds.clear();
    sharedInitialized = false;
    return;
  }
  const sharedNotes = current.filter(n => !n._isOwner);
  if (!sharedInitialized) {
    for (const n of sharedNotes) knownSharedIds.add(n.id);
    sharedInitialized = true;
    return;
  }
  for (const note of sharedNotes) {
    if (knownSharedIds.has(note.id)) continue;
    knownSharedIds.add(note.id);
    if (note.trashedAt) continue;
    const title = note.title || "(untitled note)";
    if (typeof Notification !== "undefined" &&
        Notification.permission === "granted") {
      try {
        new Notification("Ribuim", {
          body: `A note was shared with you: ${title}`,
          icon: "/ribuim.png",
          tag: "ribuim-shared-" + note.id
        });
      } catch (err) { /* ignore */ }
    }
  }
  for (const id of [...knownSharedIds]) {
    if (!sharedNotes.find(n => n.id === id)) knownSharedIds.delete(id);
  }
});

// ---------- Favicon badge ----------

let originalIcon = null;
let badgeCanvas = null;

function updateFaviconBadge(hasAlert) {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;

  if (!originalIcon) {
    originalIcon = new Image();
    // The icon is same-origin, so the canvas stays untainted and the
    // toDataURL() below works without opting into CORS. Setting crossOrigin
    // here would only cost a second fetch of the icon, under its own cache key.
    originalIcon.src = link.href;
  }

  if (!hasAlert) {
    if (originalIcon.src) link.href = originalIcon.src;
    return;
  }

  if (!badgeCanvas) {
    badgeCanvas = document.createElement("canvas");
    badgeCanvas.width = 64;
    badgeCanvas.height = 64;
  }

  function draw() {
    const ctx = badgeCanvas.getContext("2d");
    ctx.clearRect(0, 0, 64, 64);
    ctx.drawImage(originalIcon, 0, 0, 64, 64);
    ctx.fillStyle = "#d93025";
    ctx.beginPath();
    ctx.arc(52, 12, 12, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.stroke();
    link.href = badgeCanvas.toDataURL("image/png");
  }

  if (originalIcon.complete) draw();
  else originalIcon.onload = draw;
}

const dueNoteCount = computed(() => {
  const now = nowTick.value;
  return notes.value.filter(n => {
    if (!n._isOwner || n.trashedAt) return false;
    const due = toMs(n.reminderAt);
    return due && due <= now && !n.reminderDone && !n.reminderDismissed;
  }).length;
});

watch(dueNoteCount, (count) => {
  updateFaviconBadge(count > 0);
}, { immediate: true });

async function dismissBanner(noteId) {
  activeBanners.value = activeBanners.value.filter(b => b.id !== noteId);
  await dismissReminder(noteId);
}

async function dismissAllBanners() {
  const ids = activeBanners.value.map(b => b.id);
  activeBanners.value = [];
  await Promise.all(ids.map(id => dismissReminder(id)));
}

async function bannerMarkDone(noteId) {
  dismissBanner(noteId);
  await markReminderDone(noteId);
}

async function requestNotificationPermission() {
  if (typeof Notification === "undefined") return;
  if (Notification.permission === "default") {
    const result = await Notification.requestPermission();
    notificationPermission.value = result;
    if (result === "granted") {
      registerPush();
    }
  }
}

export function useReminders() {
  return {
    activeBanners,
    dismissBanner,
    dismissAllBanners,
    bannerMarkDone,
    notificationPermission,
    requestNotificationPermission
  };
}
