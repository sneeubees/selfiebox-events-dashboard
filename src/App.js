import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SignIn, SignUp, useClerk, useUser } from '@clerk/react';
import { Authenticated, AuthLoading, Unauthenticated, useAction, useConvex, useMutation, useQuery } from 'convex/react';
import { api } from './convex/_generated/api';
import { extractPlaceResult, hasGoogleMapsApiKey, loadGoogleMapsApi } from './googleMaps';
import { changedEventFieldsForSave, serializeEventForConvex } from './eventSaveFields';
import BookingPage, { getBookingTokenFromPath } from './BookingPage';
import './App.css';
import { TURNOVER_HISTORY_DATA } from './turnoverHistoryData';
import { createBoardSaveScheduler, flushBeforeUnload, TYPING_SAVE } from './boardSaveScheduler';
import { useResilientQuery } from './useResilientQuery';
import {
  BOARD_COLUMNS,
  PAYMENT_OPTIONS,
  PAYMENT_STYLES,
  PRODUCT_OPTIONS,
  PRODUCT_STYLES,
  seedEvents,
  STATUS_OPTIONS,
  STATUS_STYLES,
} from './seedData';

// Admin-only tab and the app's only user of Ant Design - loaded on demand so
// antd (~100 kB gzipped) stays out of the main bundle every user downloads.
const GoogleReviewsView = React.lazy(() => import('./GoogleReviewsView'));

const PENDING_REGISTRATION_KEY = 'sb-pending-registration';
const BOARD_RECONNECTING_MESSAGE = 'The board is reconnecting, so this change was not saved. Please try again in a moment.';
const COMMISSION_DECEMBER_MISSING_MESSAGE = "Last December's events are still loading, so this sheet is not complete yet.";
// Confirmed bookings: they can't be deleted, and moving one anywhere except
// In Progress -> Event Completed emails info@ (see convex/bookingAlerts.js).
const CONFIRMED_STATUSES = ['In Progress', 'Event Completed'];
const isStatusRevert = (fromStatus, toStatus) => CONFIRMED_STATUSES.includes(fromStatus) && fromStatus !== toStatus && !(fromStatus === 'In Progress' && toStatus === 'Event Completed');

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TURNOVER_MONTH_LABELS = {
  Jan: 'January',
  Feb: 'February',
  Mar: 'March',
  Apr: 'April',
  May: 'May',
  Jun: 'June',
  Jul: 'July',
  Aug: 'August',
  Sep: 'September',
  Oct: 'October',
  Nov: 'November',
  Dec: 'December',
};
const ROLE_OPTIONS = ['admin', 'manager', 'user'];
const STATIC_COLUMN_TYPES = {
  name: 'text',
  date: 'date',
  hours: 'text',
  time: 'text',
  branch: 'multiItem',
  products: 'multiItem',
  digitalOnly: 'check',
  status: 'singleItem',
  location: 'text',
  paymentStatus: 'singleItem',
  accounts: 'singleItem',
  quoteNumber: 'text',
  invoiceNumber: 'text',
  exVatAuto: 'number',
  vinyl: 'singleItem',
  gsAi: 'singleItem',
  imagesSent: 'singleItem',
  snappic: 'singleItem',
  attendants: 'multiItem',
  exVat: 'number',
  packageOnly: 'number',
};
const EXTENDED_BOARD_COLUMNS = [
  ...BOARD_COLUMNS.slice(0, 8),
  { key: 'accounts', label: 'Accounts' },
  { key: 'quoteNumber', label: 'Quote Number' },
  { key: 'invoiceNumber', label: 'Invoice Number' },
  ...BOARD_COLUMNS.slice(8, 14),
  { key: 'exVatAuto', label: 'ExVAT Auto' },
  ...BOARD_COLUMNS.slice(14),
];
// Inject the "Time" column right after "Hours" (start–finish range from website quotes)
const _hoursColIdx = EXTENDED_BOARD_COLUMNS.findIndex((column) => column.key === 'hours');
if (_hoursColIdx >= 0 && !EXTENDED_BOARD_COLUMNS.some((column) => column.key === 'time')) {
  EXTENDED_BOARD_COLUMNS.splice(_hoursColIdx + 1, 0, { key: 'time', label: 'Time' });
}
// Inject the "Digital Only" tick column between "Products" and "Status".
const _productsColIdx = EXTENDED_BOARD_COLUMNS.findIndex((column) => column.key === 'products');
if (_productsColIdx >= 0 && !EXTENDED_BOARD_COLUMNS.some((column) => column.key === 'digitalOnly')) {
  EXTENDED_BOARD_COLUMNS.splice(_productsColIdx + 1, 0, { key: 'digitalOnly', label: 'Digital Only' });
}
const STATIC_COLUMNS = EXTENDED_BOARD_COLUMNS.map((column) => ({
  ...column,
  type: STATIC_COLUMN_TYPES[column.key] || 'text',
  isCustom: false,
}));
const CUSTOM_COLUMN_TYPE_OPTIONS = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'singleItem', label: 'Single item' },
  { value: 'multiItem', label: 'Multi item' },
];
const eventDefaults = {
  name: '',
  eventTitle: '',
  date: '',
  draftMonth: '',
  hours: '',
  time: '',
  branch: [],
  products: [],
  productQuantities: {},
  status: '',
  digitalOnly: false,
  location: '',
  locationPlaceId: '',
  locationLat: null,
  locationLng: null,
  paymentStatus: '',
  accounts: '',
  quoteNumber: '',
  invoiceNumber: '',
  exVatAuto: '',
  vinyl: '',
  gsAi: '',
  imagesSent: '',
  snappic: '',
  attendants: [],
  exVat: '',
  packageOnly: '',
  notes: '',
  customFields: {},
  updates: [],
  files: [],
  activity: [],
};

const defaultBranchOptions = [
  { abbreviation: 'CT', fullName: 'Cape Town', color: '#d7e5f5', email: '', address: '', addressPlaceId: '', addressLat: null, addressLng: null },
  { abbreviation: 'KZN', fullName: 'KwaZulu-Natal', color: '#ffe1b8', email: '', address: '', addressPlaceId: '', addressLat: null, addressLng: null },
  { abbreviation: 'GP', fullName: 'Gauteng', color: '#c8ddf7', email: '', address: '', addressPlaceId: '', addressLat: null, addressLng: null },
];

const defaultProductOptions = PRODUCT_OPTIONS.map((fullName) => ({
  optionKey: fullName,
  abbreviation: abbreviateLabel(fullName),
  fullName,
  color: PRODUCT_STYLES[fullName]?.background || '#d9edf8',
}));

const defaultStatusOptions = STATUS_OPTIONS.map((name) => ({
  name,
  color: STATUS_STYLES[name]?.background || '#d6d6d6',
}));

const defaultPaymentOptions = PAYMENT_OPTIONS.map((name) => ({
  name,
  color: PAYMENT_STYLES[name]?.background || '#d6d6d6',
}));

const defaultYesNoOptions = [
  { name: 'Yes', color: '#2fc26d' },
  { name: 'No', color: '#d93c56' },
];

const defaultCollapsedMonthState = {
  January: true,
  February: true,
  March: false,
  April: true,
  May: true,
  June: true,
  July: true,
  August: true,
  September: true,
  October: true,
  November: true,
  December: true,
};

const monthAccentClass = {
  January: 'month-accent-1',
  February: 'month-accent-2',
  March: 'month-accent-3',
  April: 'month-accent-4',
  May: 'month-accent-5',
  June: 'month-accent-6',
  July: 'month-accent-7',
  August: 'month-accent-8',
  September: 'month-accent-9',
  October: 'month-accent-10',
  November: 'month-accent-11',
  December: 'month-accent-12',
};

const CHANGELOG_VERSIONS = [
  {
    version: 'V2.0',
    sections: [
      {
        title: 'Information & Reporting (new)',
        items: [
          'Added a full-screen Information & Reporting area, opened from the new info icon in the top bar, with its own side menu.',
          'Turnover Figures were moved directly into this page (no more popup).',
          'New General report — a business overview with quotes, in-progress and completed counts (year-on-year), this-week-vs-last-week, unit and feature usage, revenue and a status pipeline.',
          'New Clients report — top clients by bookings and by spend, each client’s preferred units, and a corporate “not booked recently” follow-up list, all with show-all pages.',
          'New Attendants report — a leaderboard of functions worked, commission earned and distance travelled, with honest coverage notes.',
          'Website Stats (Google Analytics) and SEO Stats (Search Console) pages, plus a real Quote Requests counter shown alongside the GA4 Leads figure.',
          'Every report has Region and date-range filters. This area is admin-only.',
        ],
      },
      {
        title: 'Server Health & Backups (new)',
        items: [
          'Added a live Server Health page — server CPU, memory and disk, plus per-app and container status, uptime and restart history.',
          'Automated daily off-site backups (live + staging data, the photobooth database and event photos) now run to Dropbox, with the last-backup status shown on the health page.',
        ],
      },
      {
        title: 'Board & Website Quotes',
        items: [
          'Added a “Digital Only” column that highlights the product cells on that row when ticked.',
          'Website quote submissions now map booths and experiences to the exact dashboard products, flag G/AI when an AI experience is chosen, and tick Digital Only for digital-only output automatically.',
          'The row Copy/Clone button and other small board touches were refined.',
        ],
      },
      {
        title: 'Look & Feel',
        items: [
          'Dark-mode polish across modals, tables, month headers and inputs, with a brand ambient background.',
          'Rebuilt the top-bar logo to match the website, centred the title, added a ring around the profile picture, and refined the header icons and buttons.',
        ],
      },
      {
        title: 'Infrastructure & Reliability',
        items: [
          'The server was upgraded to 4 vCPU / 8 GB memory / 200 GB storage, resolving the memory-pressure restarts.',
          'Google Analytics lead tracking (generate_lead) was wired up so website conversions flow through to analytics and Google Ads.',
        ],
      },
    ],
  },
  {
    version: 'V1.3.002',
    sections: [
      {
        title: 'Board Performance & Stability',
        items: [
          'Reduced the main board payload size to improve load reliability and reduce Convex read pressure.',
          'Fixed a live issue where the dashboard could fail to load when the yearly event query became too large.',
          'Creator profile pictures were reworked to load in a lighter way without bloating the main board query.',
          'Improved new-event behavior so the board stays focused on the new row and places the cursor directly in the Main name field.',
        ],
      },
      {
        title: 'Live Editing & Board Behavior',
        items: [
          'Strengthened event sync behavior to reduce stale overwrites during editing, adding, and deleting.',
          'Improved month-header docking and sticky behavior to keep the board layout cleaner while scrolling.',
          'Refined month header statistics styling and board header positioning for better readability.',
          'Improved the board’s remembered state so users return to the last working view more consistently.',
        ],
      },
      {
        title: 'Booking, Drawer & Reporting Refinements',
        items: [
          'Refined booking, drawer, turnover, commission, and logistics layouts to improve clarity and day-to-day usability.',
          'Improved Turnover Figures with better row styling, highlighting, nett profit calculations, and current-year calculations based on active and completed events only.',
          'Cleaned up drawer presentation for updates, files, and booking sections.',
          'Removed unstable temporary booking PDF regeneration behavior from the drawer until it can be reintroduced safely.',
        ],
      },
      {
        title: 'Infrastructure',
        items: [
          'Staging was moved to the VPS with self-hosted Convex and HTTPS.',
          'Live was prepared to move away from Convex Cloud by adding a VPS-hosted live Convex backend path.',
          'Clerk and Resend remain externally hosted.',
        ],
      },
    ],
  },
  {
    version: 'V1.3.001',
    sections: [
      {
        title: 'Board and navigation',
        items: [
          'Month sections now dock more cleanly, keep local headers visible, and support improved scrolling with pinned first columns.',
          'Search, filters, workspace year selection, top-bar layout, and header styling were refined for faster day-to-day use.',
          'A new admin-only Turnover Figures view was added to compare historical turnover by region and export it to Excel.',
        ],
      },
      {
        title: 'Booking and drawer workflow',
        items: [
          'Booking generation was tightened so past events cannot generate new booking links and booking notices are clearer.',
          'Drawer updates, files, and booking presentation were refined for readability and better spacing.',
          'The temporary drawer-side Generate PDF action was removed for now so booking testing can continue on the stable flow.',
        ],
      },
      {
        title: 'Commission, logistics, and operations',
        items: [
          'Commission tools were expanded with summaries, saved summary PDFs, turnover-linked reporting, and cleaner modal layouts.',
          'Logistics planning was improved with branch-aware timelines, setup visibility, and stronger manager planning tools.',
          'Event sync behavior was hardened to reduce stale overwrites during live editing, adding, and deleting.',
        ],
      },
    ],
  },
  {
    version: 'V1.2002',
    sections: [
      {
        title: 'Booking workflow',
        items: [
          'A Booking section was added in the drawer with unique client booking links per event.',
          'Booking forms now update the main event fields, save PDF snapshots, write into Logs, and send confirmation emails.',
          'Booking emails now go to the form email, BCC info@selfiebox.co.za, and CC the selected branch contact emails.',
          'Booking PDFs, validation, terms popup, quote and invoice references, and product-based optional extras were refined.',
        ],
      },
      {
        title: 'Commission and logistics',
        items: [
          'Commission sheets were added with saved overrides, notes, totals, saved PDF history, and landscape PDF export.',
          'Commission rates can now be edited by admins, including the per-kilometre travel rate.',
          'Travel auto-calculation now uses driving directions from the branch address to the event and back.',
          'A Logistics manager view was added with timeline bars, drag-to-order rows, and saved day planning per user.',
        ],
      },
      {
        title: 'Users, branches, and operations',
        items: [
          'Admins can assign one or more branches to each user, while users see their branches as read-only in Profile.',
          'Branch manager now stores both branch email addresses and branch addresses.',
          'Branch assignments now control which attendants users can assign, commission against, and see in logistics views.',
          'Scrollable user-rights and manage-users popups were improved for larger teams.',
        ],
      },
      {
        title: 'Board and UI improvements',
        items: [
          'Direct Google address autocomplete was improved on the board and in booking forms, while map preview remains available.',
          'Month header summaries stay visible while horizontally scrolling, with actions still reachable to the right.',
          'Drag-and-drop file upload was added in the drawer, and active-row styling and map popup controls were refined.',
          'A version badge and in-app changelog were added to the dashboard header.',
        ],
      },
      {
        title: 'Data and exports',
        items: [
          'Numeric totals were corrected for imported local currency formats and dot-decimal values such as ExVAT Auto.',
          'Commission and booking exports now save cleaner filenames and include richer PDF layouts.',
          'This release is code-only: live custom columns, label names, colors, and event data remain untouched.',
        ],
      },
    ],
  },
  {
    version: 'V1.2001',
    sections: [
      {
        title: 'Dashboard and workflow',
        items: [
          'Dark mode was added as a saved user preference.',
          'Saved custom filter views, drag-and-drop month ordering, and drag-and-drop column ordering after Payment were added.',
          'Excel export was upgraded with filtered exports, month exports, column selection, and styled .xlsx output.',
          'Search, filter, row highlighting, and header layout were refined across the board.',
        ],
      },
      {
        title: 'Events and board data',
        items: [
          'Optional Event Name was added under the main Client name.',
          'Automatic PDF extraction was added for quote numbers, invoice numbers, and ExVAT Auto values.',
          'Accounts was added alongside Payment, with matching items and monthly Fully Paid counts.',
          'Custom columns, totals for numeric columns, and import tooling were improved for final data imports.',
        ],
      },
      {
        title: 'Users, rights, and profiles',
        items: [
          'Registration now captures first name, surname, and designation, with refreshed auth styling.',
          'Managers can configure more of the board, while user rights and branch restrictions were expanded.',
          'Users can be assigned to branch groups, which affects attendants, commission views, and logistics visibility.',
        ],
      },
      {
        title: 'Environment and rollout',
        items: [
          'A dedicated staging site was created so new work can be tested safely before any live release.',
          'Live data was cloned into staging to keep testing realistic while protecting production changes.',
        ],
      },
    ],
  },
];

const COLOR_SWATCHES = [
  '#ffffff',
  '#f5f5f5',
  '#d6d6d6',
  '#7b8794',
  '#233142',
  '#b8d9ff',
  '#cfe5ff',
  '#9cc7ff',
  '#6fa8ff',
  '#d9edf8',
  '#d8f3dc',
  '#95d5b2',
  '#23b26d',
  '#1b8f58',
  '#2b61d1',
  '#274582',
  '#fee2e2',
  '#fda4af',
  '#d93c56',
  '#be123c',
  '#fef3c7',
  '#f08c2e',
  '#d97706',
  '#dfe7f6',
  '#ffe1b8',
  '#c8ddf7',
  '#eadfb8',
  '#d7c8f5',
  '#c4b5fd',
  '#8b5cf6',
  '#fbcfe8',
  '#ec4899',
];

const currencyFormatter = new Intl.NumberFormat('en-ZA', {
  style: 'currency',
  currency: 'ZAR',
  maximumFractionDigits: 0,
});

function formatSouthAfricaTimestamp(value) {
  if (!value) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat('en-ZA', {
      timeZone: 'Africa/Johannesburg',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return new Date(value).toLocaleString('en-ZA');
  }
}

function parseNumericCellValue(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }

  const input = String(value ?? '').trim();
  if (!input) {
    return 0;
  }

  const compact = input.replace(/\s+/g, '').replace(/[^0-9,.-]/g, '');
  if (!compact) {
    return 0;
  }

  const lastComma = compact.lastIndexOf(',');
  const lastDot = compact.lastIndexOf('.');
  let normalized = compact;

  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      normalized = compact.replace(/\./g, '').replace(/,/g, '.');
    } else {
      normalized = compact.replace(/,/g, '');
    }
  } else if (lastComma >= 0) {
    const decimalDigits = compact.length - lastComma - 1;
    normalized = decimalDigits > 0 && decimalDigits <= 2
      ? compact.replace(/\./g, '').replace(/,/g, '.')
      : compact.replace(/,/g, '');
  } else if (lastDot >= 0) {
    const decimalDigits = compact.length - lastDot - 1;
    normalized = decimalDigits > 0 && decimalDigits <= 2
      ? compact.replace(/,/g, '')
      : compact.replace(/\./g, '');
  }

  if (!normalized || normalized === '-' || normalized === '.' || normalized === '-.') {
    return 0;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isValidCoZaEmail(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@(?:[a-z0-9-]+\.)+co\.za$/i.test(normalized);
}

function getColumnWidth(column) {
  if (column.isCustom) {
    return 84;
  }
  if (column.key === 'name') return 260;
  if (column.key === 'date') return 70;
  if (column.key === 'hours') return 120;
  if (column.key === 'time') return 130;
  if (column.key === 'branch') return 100;
  if (column.key === 'products') return 156;
  if (column.key === 'digitalOnly') return 96;
  if (column.key === 'status') return 132;
  if (column.key === 'location') return 230;
  if (column.key === 'paymentStatus') return 104;
  if (column.key === 'accounts') return 104;
  if (column.key === 'quoteNumber') return 96;
  if (column.key === 'invoiceNumber') return 96;
  if (column.key === 'exVatAuto') return 108;
  if (column.key === 'vinyl') return 116;
  if (column.key === 'gsAi') return 86;
  if (column.key === 'imagesSent') return 102;
  if (column.key === 'snappic') return 92;
  if (column.key === 'attendants') return 120;
  if (column.key === 'exVat') return 98;
  if (column.key === 'packageOnly') return 104;
  if (column.type === 'number') return 110;
  if (column.type === 'date') return 118;
  if (column.type === 'singleItem') return 168;
  if (column.type === 'multiItem') return 146;
  return 170;
}

function createEventKey() {
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function DashboardApp() {

  const [events, setEvents] = useState(() => seedEvents.map((event) => ({ ...event, products: (event.products || []).map((product) => abbreviateLabel(product)) })));
  const { signOut } = useClerk();
  const { user: clerkUser } = useUser();
  const [selectedWorkspaceYear, setSelectedWorkspaceYear] = useState(2026);
  const currentUser = useQuery(api.users.current, {});
  const canAccessDashboard = Boolean(currentUser?.isApproved && currentUser?.isActive);
  const listedUsers = useQuery(api.users.list, currentUser?.role === 'admin' ? {} : 'skip');
  const creatorProfiles = useQuery(api.users.listCreatorProfiles, canAccessDashboard ? {} : 'skip');
  const workspaceRecords = useQuery(api.workspaces.list, canAccessDashboard ? {} : 'skip');
  const [liveEvents, boardLoad] = useResilientQuery(
    api.events.listByWorkspaceYear,
    canAccessDashboard ? { workspaceYear: selectedWorkspaceYear } : 'skip'
  );
  // While the board query is failing, the rows on screen can be behind the server,
  // and a colleague's save is usually what set it off (every save re-runs the
  // query). A save sends the whole row with no version check, so editing now could
  // quietly put their old values back. Row edits wait until the board is back.
  const boardFailing = boardLoad.failing;
  const boardFailingRef = useRef(boardFailing);
  boardFailingRef.current = boardFailing;
  const hasAnyEvents = useQuery(api.events.hasAny, canAccessDashboard ? {} : 'skip');
  const webRequestCountsByYear = useQuery(api.events.webRequestCountsByYear, canAccessDashboard ? {} : 'skip');
  const liveLabelOptions = useQuery(api.labels.listAll, canAccessDashboard ? {} : 'skip');
  const customColumnRecords = useQuery(api.columns.listAll, canAccessDashboard ? {} : 'skip');
  const staticColumnLabelRecords = useQuery(api.staticColumnLabels.listAll, canAccessDashboard ? {} : 'skip');
  const currentColumnRights = useQuery(api.permissions.currentUserRights, canAccessDashboard ? {} : 'skip');
  const allColumnPermissions = useQuery(api.permissions.listAll, canAccessDashboard && currentUser?.role === 'admin' ? {} : 'skip');
  const syncCurrentUser = useMutation(api.users.syncCurrentUser);
  const updateMyProfile = useMutation(api.users.updateMyProfile);
  const updateMonthOrderMutation = useMutation(api.users.updateMonthOrder);
  const updateColumnOrderAfterPaymentMutation = useMutation(api.users.updateColumnOrderAfterPayment);
  const updateLogisticsDayOrdersMutation = useMutation(api.users.updateLogisticsDayOrders);
  const updateManagedUserMutation = useMutation(api.users.update);
  const updateStaticColumnLabelMutation = useMutation(api.staticColumnLabels.upsert);
  const removeManagedUserAction = useAction(api.adminUsers.removeWithClerk);
  const createNextWorkspaceYear = useMutation(api.workspaces.createNextYear);
  const ensureWorkspaceYear = useMutation(api.workspaces.ensureYear);
  const seedInitialEvents = useMutation(api.events.seedInitialData);
  const seedInitialLabels = useMutation(api.labels.seedInitialData);
  const upsertEventMutation = useMutation(api.events.upsert);
  const removeEventMutation = useMutation(api.events.remove);
  const cloneEventMutation = useMutation(api.events.cloneEvent);
  const createLinkedRowsMutation = useMutation(api.bookingGroups.createLinkedRows);
  const unlinkFromGroupMutation = useMutation(api.bookingGroups.unlinkFromGroup);
  // Rows whose next save must move the status of the whole linked booking.
  const pendingGroupStatusRef = useRef(new Set());
  const [groupStatusPrompt, setGroupStatusPrompt] = useState(null); // { eventId, statusName, count }
  // Snappic on a linked row asks the same question (it used to tick every linked day silently).
  const pendingGroupSnappicRef = useRef(new Set());
  const [groupSnappicPrompt, setGroupSnappicPrompt] = useState(null); // { eventId, value, count }
  const upsertLabelOptionMutation = useMutation(api.labels.upsert);
  const removeLabelOptionMutation = useMutation(api.labels.remove);
  const createCustomColumnMutation = useMutation(api.columns.create);
  const renameCustomColumnMutation = useMutation(api.columns.rename);
  const removeCustomColumnMutation = useMutation(api.columns.remove);
  const convertCustomColumnToSingleItemMutation = useMutation(api.columns.convertToSingleItem);
  const upsertColumnPermissionMutation = useMutation(api.permissions.upsert);
  const removeColumnPermissionMutation = useMutation(api.permissions.remove);
  const addEventUpdateMutation = useMutation(api.collaboration.addUpdate);
  const logActivityMutation = useMutation(api.collaboration.logActivity);
  const generateEventFileUploadUrl = useMutation(api.files.generateUploadUrl);
  const saveUploadedEventFile = useMutation(api.files.saveUploadedFile);
  const extractUploadedDocumentNumber = useAction(api.documentNumbers.extractUploadedDocumentNumber);
  const applyExtractedPdfDataMutation = useMutation(api.events.applyExtractedPdfDataFromAction);
  // PDFs whose quote/invoice number could not be read (shown with a Retry in
  // the drawer's Files tab instead of failing silently).
  const [pdfReadFailures, setPdfReadFailures] = useState([]);
  // Bumped when a row's post-save lock expires, so the merge below re-runs and
  // picks up server changes (e.g. PDF numbers) that arrived while it was locked.
  const [remergeTick, setRemergeTick] = useState(0);
  // Saves that the server rejected. They used to fail silently (console only):
  // the edit stayed on screen and was quietly reverted by the next data push.
  const [saveFailures, setSaveFailures] = useState([]);
  const pdfExtractionQueueRef = useRef(Promise.resolve());
  const removeUploadedEventFile = useMutation(api.files.removeFile);
  const saveAttendantFileMutation = useMutation(api.attendants.saveFile);
  const removeAttendantFileMutation = useMutation(api.attendants.removeFile);
  const generateBookingLinkMutation = useMutation(api.bookings.generateForEvent);
  const saveCommissionSummarySnapshotMutation = useMutation(api.commissions.saveSummarySnapshot);
  const saveCommissionSnapshotMutation = useMutation(api.commissions.saveSnapshot);
  const saveCommissionOverrideMutation = useMutation(api.commissions.saveOverride);
  const saveCommissionRatesMutation = useMutation(api.commissions.saveRates);
  const [search, setSearch] = useState('');
  const [newOnlyMode, setNewOnlyMode] = useState(false);
  // Which board year the merged `events` state currently belongs to. While a
  // year switch is loading, `yearEvents` is empty, so New-mode must not auto-exit.
  const [loadedEventsYear, setLoadedEventsYear] = useState(null);
  const selectedWorkspaceYearRef = useRef(selectedWorkspaceYear);
  selectedWorkspaceYearRef.current = selectedWorkspaceYear;
  // Linked-booking filter: set by clicking a row's group badge; shows only that
  // booking's rows (all months on this board). Cleared by clicking the badge
  // again, the chip, or the Filter "x" (Johan, 2026-10-12).
  const [groupFilterId, setGroupFilterId] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedBranches, setSelectedBranches] = useState([]);
  const [savedFilterViews, setSavedFilterViews] = useState([]);
  const [saveFilterViewModalOpen, setSaveFilterViewModalOpen] = useState(false);
  const [newFilterViewName, setNewFilterViewName] = useState('');
  const [commissionDialog, setCommissionDialog] = useState({
    isOpen: false,
    month: '',
    attendant: '',
    period: 'all',
    overrides: {},
  });
  const [showCommissionRatesModal, setShowCommissionRatesModal] = useState(false);
  const [showCommissionSummaryModal, setShowCommissionSummaryModal] = useState(false);
  const [showCommissionSummarySnapshotsModal, setShowCommissionSummarySnapshotsModal] = useState(false);
  const [showWebsiteStats, setShowWebsiteStats] = useState(false);
  const [statsInitialTab, setStatsInitialTab] = useState('turnover');
  const [statsRange, setStatsRange] = useState('7d');
  const [turnoverRegion, setTurnoverRegion] = useState('combined');
  const [turnoverNetProfitPct, setTurnoverNetProfitPct] = useState('70');
  const [commissionRatesForm, setCommissionRatesForm] = useState({
    twoHours: '500',
    threeHours: '550',
    fourHours: '600',
    fiveHours: '650',
    sixPlusHours: '1000',
    perKmRate: '3',
  });
  const [showCommissionSnapshotsModal, setShowCommissionSnapshotsModal] = useState(false);
  const [attendantExpandedKey, setAttendantExpandedKey] = useState('');
  const [pendingAttendantFileCategory, setPendingAttendantFileCategory] = useState('');
  const [showChangelogModal, setShowChangelogModal] = useState(false);
  const commissionRatesRecord = useQuery(api.commissions.getRates, canAccessDashboard && currentUser?.role === 'admin' ? {} : 'skip');
  // This year's turnover for Info & Reporting: fetched when the page opens, when the
  // board year changes and on Refresh. As a live subscription it re-read the whole
  // year on every board save while the page sat open.
  const convexClient = useConvex();
  const turnoverWanted = Boolean(canAccessDashboard && currentUser?.role === 'admin' && showWebsiteStats);
  const [liveTurnoverRecords, setLiveTurnoverRecords] = useState(undefined);
  const [turnoverRefreshKey, setTurnoverRefreshKey] = useState(0);
  useEffect(() => {
    if (!turnoverWanted) {
      setLiveTurnoverRecords(undefined);
      return undefined;
    }
    let cancelled = false;
    setLiveTurnoverRecords(undefined);
    convexClient.query(api.turnover.getLiveTurnover, { workspaceYear: selectedWorkspaceYear })
      .then((records) => { if (!cancelled) setLiveTurnoverRecords(records); })
      .catch((error) => {
        console.error('Failed to load turnover', error);
        if (!cancelled) setLiveTurnoverRecords(null);
      });
    return () => { cancelled = true; };
  }, [convexClient, turnoverWanted, selectedWorkspaceYear, turnoverRefreshKey]);
  const commissionOverrideRecords = useQuery(
    api.commissions.listOverrides,
    canAccessDashboard && commissionDialog.isOpen && commissionDialog.month && commissionDialog.attendant
      ? {
          month: commissionDialog.month,
          year: selectedWorkspaceYear,
          attendant: commissionDialog.attendant,
        }
      : 'skip'
  );
  const commissionMonthOverrideRecords = useQuery(
    api.commissions.listMonthOverrides,
    canAccessDashboard && commissionDialog.isOpen && commissionDialog.month
      ? {
          month: commissionDialog.month,
          year: selectedWorkspaceYear,
        }
      : 'skip'
  );
  const commissionSnapshots = useQuery(
    api.commissions.listSnapshots,
    canAccessDashboard && showCommissionSnapshotsModal && commissionDialog.month && commissionDialog.attendant
      ? {
          month: commissionDialog.month,
          year: selectedWorkspaceYear,
          attendant: commissionDialog.attendant,
        }
      : 'skip'
  );
  const [previousCommissionYearEvents, previousCommissionYearLoad] = useResilientQuery(
    api.events.listByWorkspaceYear,
    canAccessDashboard && commissionDialog.isOpen && commissionDialog.month === 'January' && selectedWorkspaceYear > 0
      ? { workspaceYear: selectedWorkspaceYear - 1 }
      : 'skip'
  );
  const [logisticsDialog, setLogisticsDialog] = useState({
    isOpen: false,
    month: '',
    selectedDate: '',
    selectedBranches: [],
    ordersByDate: {},
  });
  const [draggedLogisticsRowId, setDraggedLogisticsRowId] = useState('');
  const [dragOverLogisticsRowId, setDragOverLogisticsRowId] = useState('');
  const [branchOptions, setBranchOptions] = useState(defaultBranchOptions);
  const [branchManagerOpen, setBranchManagerOpen] = useState(false);
  const [branchEditorEventId, setBranchEditorEventId] = useState(null);
  const [newBranchFullName, setNewBranchFullName] = useState('');
  const [newBranchAbbreviation, setNewBranchAbbreviation] = useState('');
  const [newBranchColor, setNewBranchColor] = useState('#b8d9ff');
  const [newBranchEmail, setNewBranchEmail] = useState('');
  const [newBranchAddress, setNewBranchAddress] = useState('');
  const [newBranchAddressPlaceId, setNewBranchAddressPlaceId] = useState('');
  const [newBranchAddressLat, setNewBranchAddressLat] = useState(null);
  const [newBranchAddressLng, setNewBranchAddressLng] = useState(null);
  const [branchDrafts, setBranchDrafts] = useState({});
  const [selectedProducts, setSelectedProducts] = useState([]);
  const [productOptions, setProductOptions] = useState(defaultProductOptions);
  const [productManagerOpen, setProductManagerOpen] = useState(false);
  const [productEditorEventId, setProductEditorEventId] = useState(null);
  const [newProductFullName, setNewProductFullName] = useState('');
  const [newProductAbbreviation, setNewProductAbbreviation] = useState('');
  const [newProductColor, setNewProductColor] = useState('#d9edf8');
  const [productDrafts, setProductDrafts] = useState({});
  const [selectedStatuses, setSelectedStatuses] = useState([]);
  const [statusOptions, setStatusOptions] = useState(defaultStatusOptions);
  const [statusManagerOpen, setStatusManagerOpen] = useState(false);
  const [statusEditorEventId, setStatusEditorEventId] = useState(null);
  const [newStatusName, setNewStatusName] = useState('');
  const [newStatusColor, setNewStatusColor] = useState('#23b26d');
  const [statusDrafts, setStatusDrafts] = useState({});
  const [selectedPayments, setSelectedPayments] = useState([]);
  const [selectedAttendants, setSelectedAttendants] = useState([]);
  const [managedSingleOptions, setManagedSingleOptions] = useState({
    paymentStatus: defaultPaymentOptions,
    accounts: defaultPaymentOptions,
    vinyl: defaultYesNoOptions,
    gsAi: defaultYesNoOptions,
    imagesSent: defaultYesNoOptions,
    snappic: defaultYesNoOptions,
  });
  const [managedSingleManagerKey, setManagedSingleManagerKey] = useState('');
  const [managedSingleEditor, setManagedSingleEditor] = useState({ columnKey: '', eventId: '' });
  const [newManagedOptionName, setNewManagedOptionName] = useState('');
  const [newManagedOptionColor, setNewManagedOptionColor] = useState('#d6d6d6');
  const [managedSingleDrafts, setManagedSingleDrafts] = useState({});
  const [customOptionManagerKey, setCustomOptionManagerKey] = useState('');
  const [customOptionEditor, setCustomOptionEditor] = useState({ columnKey: '', eventId: '' });
  const [newCustomOptionName, setNewCustomOptionName] = useState('');
  const [newCustomOptionColor, setNewCustomOptionColor] = useState('#d6d6d6');
  const [customOptionDrafts, setCustomOptionDrafts] = useState({});
  const [attendantOptions, setAttendantOptions] = useState(() => Array.from(new Set(seedEvents.flatMap((event) => event.attendants || []))).map((fullName) => ({ fullName, branchKey: '' })));
  const [attendantManagerOpen, setAttendantManagerOpen] = useState(false);
  const [attendantEditorEventId, setAttendantEditorEventId] = useState('');
  const [newAttendantName, setNewAttendantName] = useState('');
  const [newAttendantBranch, setNewAttendantBranch] = useState('');
  const [attendantDrafts, setAttendantDrafts] = useState({});
  const [collapsedMonths, setCollapsedMonths] = useState(defaultCollapsedMonthState);
  const [monthOrder, setMonthOrder] = useState(monthNames);
  const [draggedMonth, setDraggedMonth] = useState('');
  const [dragOverMonth, setDragOverMonth] = useState('');
  const [columnOrderAfterPaymentDraft, setColumnOrderAfterPaymentDraft] = useState([]);
  const [draggedColumnKey, setDraggedColumnKey] = useState('');
  const [dragOverColumnKey, setDragOverColumnKey] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [activeRowId, setActiveRowId] = useState('');
  useEffect(() => {
    if (currentUser === undefined) {
      return;
    }

    const pendingOrder = pendingMonthOrderRef.current;
    const storedOrder = currentUser && typeof window !== 'undefined'
      ? (() => {
          const parsed = readUserScopedStorage({
            currentUser,
            getKey: getMonthOrderStorageKey,
            fallbackValue: null,
          });
          return Array.isArray(parsed) && parsed.length === monthNames.length ? parsed : null;
        })()
      : null;

    const savedOrder = storedOrder || (currentUser?.monthOrder?.length === monthNames.length ? currentUser.monthOrder : null);

    if (savedOrder) {
      if (pendingOrder) {
        if (JSON.stringify(savedOrder) === JSON.stringify(pendingOrder)) {
          pendingMonthOrderRef.current = null;
        } else {
          return;
        }
      }
      setMonthOrder(savedOrder);
      return;
    }

    if (currentUser && !pendingOrder) {
      setMonthOrder(monthNames);
    }
  }, [currentUser]);
  useEffect(() => {
    boardViewHydratedRef.current = false;
    if (!currentUser || typeof window === 'undefined') {
      setCollapsedMonths(defaultCollapsedMonthState);
      return;
    }

    skipBoardViewPersistRef.current = true;
    try {
      const parsed = readUserScopedStorage({
        currentUser,
        getKey: getBoardViewStorageKey,
        fallbackValue: null,
      });
      const nextCollapsedMonths = monthNames.reduce((accumulator, month) => {
        accumulator[month] = typeof parsed?.collapsedMonths?.[month] === 'boolean'
          ? parsed.collapsedMonths[month]
          : defaultCollapsedMonthState[month];
        return accumulator;
      }, {});

      if (typeof parsed?.selectedWorkspaceYear === 'number' && Number.isFinite(parsed.selectedWorkspaceYear)) {
        setSelectedWorkspaceYear(parsed.selectedWorkspaceYear);
      }

      setCollapsedMonths(nextCollapsedMonths);
    } catch {
      setCollapsedMonths(defaultCollapsedMonthState);
    }

    boardViewHydratedRef.current = true;
  }, [currentUser]);
  useEffect(() => {
    if (!boardViewHydratedRef.current || !currentUser || typeof window === 'undefined' || search.trim()) {
      return;
    }
    if (skipBoardViewPersistRef.current) {
      skipBoardViewPersistRef.current = false;
      return;
    }

    writeUserScopedStorage({
      currentUser,
      getKey: getBoardViewStorageKey,
      value: {
        selectedWorkspaceYear,
        collapsedMonths,
      },
    });
  }, [collapsedMonths, currentUser, search, selectedWorkspaceYear]);
  useEffect(() => {
    filtersHydratedRef.current = false;
    if (!currentUser || typeof window === 'undefined') {
      setSavedFilterViews([]);
      setSelectedBranches([]);
      setSelectedProducts([]);
      setSelectedStatuses([]);
      setSelectedPayments([]);
      setSelectedAttendants([]);
      return;
    }

    skipActiveFiltersPersistRef.current = true;
    skipSavedFilterViewsPersistRef.current = true;
    try {
      const savedViewsParsed = readUserScopedStorage({
        currentUser,
        getKey: getSavedFilterViewsStorageKey,
        fallbackValue: [],
      });
      setSavedFilterViews(Array.isArray(savedViewsParsed) ? savedViewsParsed.slice(0, 8) : []);

      const activeFilters = readUserScopedStorage({
        currentUser,
        getKey: getActiveFilterStateStorageKey,
        fallbackValue: null,
      });
      setSelectedBranches(Array.isArray(activeFilters?.branches) ? activeFilters.branches : []);
      setSelectedProducts(Array.isArray(activeFilters?.products) ? activeFilters.products : []);
      setSelectedStatuses(Array.isArray(activeFilters?.statuses) ? activeFilters.statuses : []);
      setSelectedPayments(Array.isArray(activeFilters?.payments) ? activeFilters.payments : []);
      setSelectedAttendants(Array.isArray(activeFilters?.attendants) ? activeFilters.attendants : []);
    } catch {
      setSavedFilterViews([]);
      setSelectedBranches([]);
      setSelectedProducts([]);
      setSelectedStatuses([]);
      setSelectedPayments([]);
      setSelectedAttendants([]);
    }

    filtersHydratedRef.current = true;
  }, [currentUser]);
  useEffect(() => {
    if (!filtersHydratedRef.current || !currentUser || typeof window === 'undefined') {
      return;
    }
    if (skipActiveFiltersPersistRef.current) {
      skipActiveFiltersPersistRef.current = false;
      return;
    }
    writeUserScopedStorage({
      currentUser,
      getKey: getActiveFilterStateStorageKey,
      value: {
        branches: selectedBranches,
        products: selectedProducts,
        statuses: selectedStatuses,
        payments: selectedPayments,
        attendants: selectedAttendants,
      },
    });
  }, [currentUser, selectedBranches, selectedProducts, selectedStatuses, selectedPayments, selectedAttendants]);
  useEffect(() => {
    if (!filtersHydratedRef.current || !currentUser || typeof window === 'undefined') {
      return;
    }
    if (skipSavedFilterViewsPersistRef.current) {
      skipSavedFilterViewsPersistRef.current = false;
      return;
    }
    writeUserScopedStorage({
      currentUser,
      getKey: getSavedFilterViewsStorageKey,
      value: savedFilterViews.slice(0, 8),
    });
  }, [currentUser, savedFilterViews]);
  useEffect(() => {
    setColumnOrderAfterPaymentDraft(currentUser?.columnOrderAfterPayment || []);
  }, [currentUser?.columnOrderAfterPayment]);
  const commissionSummarySnapshots = useQuery(
    api.commissions.listSummarySnapshots,
    canAccessDashboard && showCommissionSummarySnapshotsModal && commissionDialog.month
      ? {
          month: commissionDialog.month,
          year: selectedWorkspaceYear,
          period: commissionDialog.period,
        }
      : 'skip'
  );
  const eventUpdateEntries = useQuery(api.collaboration.listEventUpdates, canAccessDashboard && selectedId ? { eventKey: selectedId } : 'skip');
  const eventActivityEntries = useQuery(api.collaboration.listEventActivity, canAccessDashboard && selectedId ? { eventKey: selectedId } : 'skip');
  const eventFileEntries = useQuery(api.files.listEventFiles, canAccessDashboard && selectedId ? { eventKey: selectedId } : 'skip');
  const [bookingRefreshKey] = useState(0);
  const eventBookingRecord = useQuery(api.bookings.getForEvent, canAccessDashboard && selectedId ? { eventKey: selectedId, refreshKey: bookingRefreshKey } : 'skip');
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  // Only subscribed while the Board activities drawer is open: every board
  // save re-runs this feed for each subscriber, and the drawer is closed by
  // default, so an always-on subscription was ~half of all backend query time.
  const workspaceActivityEntries = useQuery(
    api.collaboration.listWorkspaceActivity,
    canAccessDashboard && activitiesOpen ? { workspaceYear: selectedWorkspaceYear, limit: 200 } : 'skip'
  );
  const [drawerTab, setDrawerTab] = useState('updates');
  const [draftUpdate, setDraftUpdate] = useState('');
  const [draftUpdatesByEvent, setDraftUpdatesByEvent] = useState({});
  const [showAddModal, setShowAddModal] = useState(false);
  const [showAddColumnModal, setShowAddColumnModal] = useState(false);
  const [newColumnName, setNewColumnName] = useState('');
  const [newColumnType, setNewColumnType] = useState('text');
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showUsersModal, setShowUsersModal] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [yearMenuOpen, setYearMenuOpen] = useState(false);
  const [exportDialog, setExportDialog] = useState({ isOpen: false, title: '', filename: '', scope: 'workspace', sheets: [], selectedKeys: [] });
  const [previewFile, setPreviewFile] = useState(null);
  const [locationPreview, setLocationPreview] = useState(null);
  const [editingUserId, setEditingUserId] = useState('');
  const [profileForm, setProfileForm] = useState({ firstName: '', surname: '', designation: '', email: '', role: '', profilePic: '', theme: 'light', assignedBranches: [] });
  const [managedUserForm, setManagedUserForm] = useState({ firstName: '', surname: '', designation: '', email: '', role: 'user', profilePic: '', isApproved: false, assignedBranches: [] });
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  // "+ Add Year" adds the next year on every call, so repeat clicks while the
  // first is still saving must be ignored (27 Oct 2026: a slow save plus a few
  // clicks made 2029, 2030 and 2031).
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const creatingWorkspaceRef = useRef(false);
  const [confirmDialog, setConfirmDialog] = useState({ isOpen: false, title: '', message: '', confirmLabel: 'Confirm', tone: 'default' });
  const [noticeDialog, setNoticeDialog] = useState({ isOpen: false, title: '', message: '' });
  const [duplicateDialog, setDuplicateDialog] = useState({ isOpen: false, eventId: '', step: 'reason', rows: [], single: null, saving: false });
  const [dupDateEditor, setDupDateEditor] = useState(null);
  const linkedGroupInfo = useQuery(api.bookingGroups.getGroupInfo, canAccessDashboard && selectedId ? { eventKey: selectedId } : 'skip');
  // bookingGroupId -> number of rows on this year's board (for the row badge).
  const groupSizes = useMemo(() => {
    const sizes = new Map();
    events.forEach((event) => { if (event.bookingGroupId) sizes.set(event.bookingGroupId, (sizes.get(event.bookingGroupId) || 0) + 1); });
    return sizes;
  }, [events]);
  const [renameDialog, setRenameDialog] = useState({ isOpen: false, columnKey: '', value: '' });
  const [dateEditor, setDateEditor] = useState({ eventId: '', columnKey: 'date', value: '' });
  const [eventForm, setEventForm] = useState({ ...eventDefaults });
  const [adminMenuColumn, setAdminMenuColumn] = useState(null);
  const [adminMenuPosition, setAdminMenuPosition] = useState({ top: 0, left: 0 });
  const [rightsColumnKey, setRightsColumnKey] = useState('');
  const users = useMemo(() => listedUsers ?? (currentUser ? [currentUser] : []), [listedUsers, currentUser]);
  const creatorProfileMap = useMemo(
    () =>
      new Map(
        (creatorProfiles || []).map((profile) => [
          String(profile.id),
          {
            fullName: profile.fullName || '',
            profilePic: profile.profilePic || '',
          },
        ])
      ),
    [creatorProfiles]
  );
  const customColumns = useMemo(() => (customColumnRecords || []).map((column) => ({ key: column.columnKey, label: column.label, type: column.type, isCustom: true })), [customColumnRecords]);
  const columnLabels = useMemo(() => {
    const defaults = Object.fromEntries(STATIC_COLUMNS.map((column) => [column.key, column.label]));
    return {
      ...defaults,
      ...Object.fromEntries((staticColumnLabelRecords || []).map((record) => [record.columnKey, record.label])),
    };
  }, [staticColumnLabelRecords]);
  const allColumns = useMemo(
    () => orderColumnsAfterPayment([...STATIC_COLUMNS, ...customColumns], columnOrderAfterPaymentDraft.length ? columnOrderAfterPaymentDraft : (currentUser?.columnOrderAfterPayment || [])),
    [columnOrderAfterPaymentDraft, customColumns, currentUser?.columnOrderAfterPayment]
  );
  const columnVisibility = useMemo(() => Object.fromEntries(allColumns.map((column) => [column.key, true])), [allColumns]);
  const permissionsByColumn = useMemo(() => (allColumnPermissions || []).reduce((accumulator, permission) => {
    accumulator[permission.columnKey] = [...(accumulator[permission.columnKey] || []), permission];
    return accumulator;
  }, {}), [allColumnPermissions]);
  const effectiveColumnRights = useMemo(() => Object.fromEntries(allColumns.map((column) => [column.key, currentUser?.role === 'admin' ? { canView: true, canEdit: true } : (currentColumnRights?.[column.key] || { canView: true, canEdit: true })])), [allColumns, currentColumnRights, currentUser]);
  // Adding, copying and deleting rows wait too while the board query is failing:
  // the notice says editing is paused, and a new row could not be typed into.
  const canManageRows = !boardFailing && (effectiveColumnRights.name?.canEdit ?? true);
  const canConfigureBoard = ['admin', 'manager'].includes(currentUser?.role || '');
  const workspaceYears = useMemo(() => {
    if (workspaceRecords === undefined) {
      return [2026, 2027];
    }
    if (!workspaceRecords.length) {
      return [];
    }
    return workspaceRecords.map((workspace) => workspace.year).sort((left, right) => left - right);
  }, [workspaceRecords]);
  const boardSurfaceRef = useRef(null);
  const eventRowRefs = useRef(new Map());
  const pendingDateAnchorRef = useRef(null);
  const pendingNewEventFocusRef = useRef(null);

  // Publish the board scrollport's visible content width as a global CSS var so
  // the (sticky, both-axes) month header can be capped to exactly that width and
  // stay fully on screen with its side gaps at any horizontal scroll position.
  // Set on documentElement (not the React-managed board-surface node) to avoid
  // any inline-style reconciliation conflict. rAF retry handles the board
  // mounting after auth/loading gates.
  useEffect(() => {
    let ro;
    let raf;
    const publish = () => {
      const surface = boardSurfaceRef.current;
      if (!surface) return;
      // clientWidth == the visible content width where the rows actually clip
      // (with no scrollbar-gutter reserved, the vertical scrollbar is subtracted
      // from clientWidth exactly like it is from the rows' clip edge), so the
      // frozen header spans precisely that - no leak, no over-width.
      const width = Math.max(0, surface.clientWidth);
      document.documentElement.style.setProperty('--visible-board-width', `${width}px`);
      // Dock the column-header row exactly at the month header's bottom (its
      // height varies with padding/stat-wrapping) instead of a hardcoded 46px.
      const anyHeader = surface.querySelector('.month-header');
      if (anyHeader) {
        document.documentElement.style.setProperty('--month-header-height', `${Math.round(anyHeader.getBoundingClientRect().height)}px`);
      }
    };
    const attach = () => {
      const surface = boardSurfaceRef.current;
      if (!surface) { raf = requestAnimationFrame(attach); return; }
      publish();
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(publish);
        ro.observe(surface);
      }
    };
    attach();
    window.addEventListener('resize', publish);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', publish);
      document.documentElement.style.removeProperty('--visible-board-width');
    };
  }, []);
  const userSyncKeyRef = useRef('');
  const eventsSeededRef = useRef(false);
  const labelsSeededRef = useRef(false);
  const customColumnTypeFixRef = useRef(false);
  const pendingMonthOrderRef = useRef(null);
  const boardViewHydratedRef = useRef(false);
  const filtersHydratedRef = useRef(false);
  const skipBoardViewPersistRef = useRef(false);
  const skipActiveFiltersPersistRef = useRef(false);
  const skipSavedFilterViewsPersistRef = useRef(false);
  const eventsRef = useRef(events);
  // Pending events.upsert per row (typed cell edits wait for blur / 2 s idle).
  const [boardSaveScheduler] = useState(() => createBoardSaveScheduler());
  const eventPersistVersionsRef = useRef(new Map());
  // Fields edited on each row since its last save was sent ("*" = whole row).
  const dirtyEventFieldsRef = useRef(new Map());
  const eventDeleteVersionsRef = useRef(new Map());
  const commissionOverrideSaveTimeoutsRef = useRef(new Map());
  const commissionOverridesLoadedKeyRef = useRef('');
  const searchCollapsedStateRef = useRef(null);
  const eventSyncLocksRef = useRef(new Map());
  const eventFileInputRef = useRef(null);
  const attendantFileInputRef = useRef(null);
  const confirmResolverRef = useRef(null);
  const [isFileDropActive, setIsFileDropActive] = useState(false);

  const visibleColumns = useMemo(() => allColumns.filter((column) => columnVisibility[column.key] && (effectiveColumnRights[column.key]?.canView ?? true)), [allColumns, columnVisibility, effectiveColumnRights]);
  const customItemColumnKeys = useMemo(() => new Set(customColumns.filter((column) => ['singleItem', 'multiItem'].includes(column.type)).map((column) => column.key)), [customColumns]);
  const customItemOptionsByColumn = useMemo(() => {
    const grouped = {};
    (liveLabelOptions || []).forEach((option) => {
      if (!customItemColumnKeys.has(option.columnKey)) {
        return;
      }
      grouped[option.columnKey] = [...(grouped[option.columnKey] || []), { name: option.name, color: option.color, order: option.order, optionKey: option.optionKey }];
    });
    return Object.fromEntries(Object.entries(grouped).map(([columnKey, options]) => [columnKey, options.sort((left, right) => left.name.localeCompare(right.name) || left.order - right.order)]));
  }, [customItemColumnKeys, liveLabelOptions]);
  const customItemStyles = useMemo(() => Object.fromEntries(Object.entries(customItemOptionsByColumn).map(([columnKey, options]) => [columnKey, Object.fromEntries(options.map((option) => [option.name, { background: option.color, color: getContrastColor(option.color) }]))])), [customItemOptionsByColumn]);
  const customColumnWidths = useMemo(() => Object.fromEntries(customColumns.map((column) => {
      const headerLength = String(column.label || '').trim().length;
      const optionLength = (customItemOptionsByColumn[column.key] || []).reduce((longest, option) => Math.max(longest, String(option.name || '').trim().length), 0);
      const valueLength = events.reduce((longest, event) => {
        const value = (event.customFields || {})[column.key];
        if (Array.isArray(value)) {
          return Math.max(longest, ...value.map((item) => String(item || '').trim().length), 0);
        }
        return Math.max(longest, String(value || '').trim().length);
      }, 0);
      const longestLength = Math.max(headerLength, optionLength, valueLength, 6);
      const padding = ['singleItem', 'multiItem'].includes(column.type) ? 44 : 30;
      return [column.key, Math.max(120, Math.min(320, longestLength * 9 + padding))];
    })), [customColumns, customItemOptionsByColumn, events]);
  const branchAbbreviations = useMemo(() => branchOptions.map((option) => option.abbreviation), [branchOptions]);
  const branchStyles = useMemo(() => Object.fromEntries(branchOptions.map((option) => [option.abbreviation, { background: option.color, color: getContrastColor(option.color) }])), [branchOptions]);
  const branchFullNames = useMemo(() => Object.fromEntries(branchOptions.map((option) => [option.abbreviation, option.fullName])), [branchOptions]);
  const branchAddressMap = useMemo(
    () => Object.fromEntries(branchOptions.map((option) => [option.abbreviation, {
      address: option.address || '',
      lat: typeof option.addressLat === 'number' ? option.addressLat : null,
      lng: typeof option.addressLng === 'number' ? option.addressLng : null,
    }])),
    [branchOptions]
  );
  const commissionRates = useMemo(
    () => normalizeCommissionRates(commissionRatesRecord),
    [commissionRatesRecord]
  );
  const currentUserAssignedBranches = useMemo(() => Array.isArray(currentUser?.assignedBranches) ? currentUser.assignedBranches : [], [currentUser?.assignedBranches]);
  const hasUserAttendantBranchRestrictions = currentUserAssignedBranches.length > 0;
  const attendantBranchMap = useMemo(() => Object.fromEntries(attendantOptions.map((option) => [option.fullName, option.branchKey || ''])), [attendantOptions]);
  const attendantRecordMap = useMemo(() => Object.fromEntries(attendantOptions.map((option) => [option.fullName, option])), [attendantOptions]);
  const attendantDisplayNameMap = useMemo(
    () => Object.fromEntries(attendantOptions.map((option) => [option.fullName, option.displayName || option.fullName])),
    [attendantOptions]
  );
  const getAttendantDisplayName = useCallback((name) => attendantDisplayNameMap[name] || name, [attendantDisplayNameMap]);
  const currentCommissionAttendantRecord = useMemo(
    () => attendantRecordMap[commissionDialog.attendant] || null,
    [attendantRecordMap, commissionDialog.attendant]
  );
  const selectedBranchEvent = useMemo(() => events.find((event) => event.id === branchEditorEventId) || null, [branchEditorEventId, events]);
  const productAbbreviations = useMemo(() => productOptions.map((option) => option.abbreviation), [productOptions]);
  const productStyles = useMemo(() => Object.fromEntries(productOptions.map((option) => [option.abbreviation, { background: option.color, color: getContrastColor(option.color) }])), [productOptions]);
  const productFullNames = useMemo(() => Object.fromEntries(productOptions.map((option) => [option.abbreviation, option.fullName])), [productOptions]);
  const selectedProductEvent = useMemo(() => events.find((event) => event.id === productEditorEventId) || null, [productEditorEventId, events]);
  const statusNames = useMemo(() => statusOptions.map((option) => option.name), [statusOptions]);
  const statusStyles = useMemo(() => Object.fromEntries(statusOptions.map((option) => [option.name, { background: option.color, color: getContrastColor(option.color) }])), [statusOptions]);
  const selectedStatusEvent = useMemo(() => events.find((event) => event.id === statusEditorEventId) || null, [statusEditorEventId, events]);
  const managedSingleStyles = useMemo(() => Object.fromEntries(Object.entries(managedSingleOptions).map(([columnKey, options]) => [columnKey, Object.fromEntries(options.map((option) => [option.name, { background: option.color, color: getContrastColor(option.color) }]))])), [managedSingleOptions]);
  const selectedManagedSingleEvent = useMemo(() => events.find((event) => event.id === managedSingleEditor.eventId) || null, [managedSingleEditor.eventId, events]);
  const selectedCustomOptionEvent = useMemo(() => events.find((event) => event.id === customOptionEditor.eventId) || null, [customOptionEditor.eventId, events]);
  const attendantStyles = useMemo(() => Object.fromEntries(attendantOptions.map((option) => {
    const branchStyle = branchStyles[option.branchKey];
    return [
      option.fullName,
      branchStyle || { background: '#dfe7f6', color: getContrastColor('#dfe7f6') },
    ];
  })), [attendantOptions, branchStyles]);
  const branchScopedAttendantOptions = useMemo(() => {
    if (!hasUserAttendantBranchRestrictions) {
      return attendantOptions;
    }
    return attendantOptions.filter((option) => option.branchKey && currentUserAssignedBranches.includes(option.branchKey));
  }, [attendantOptions, currentUserAssignedBranches, hasUserAttendantBranchRestrictions]);
  const filteredAttendantOptions = useMemo(() => {
    if (!selectedBranches.length) {
      return branchScopedAttendantOptions;
    }
    return branchScopedAttendantOptions.filter((option) => !option.branchKey || selectedBranches.includes(option.branchKey));
  }, [branchScopedAttendantOptions, selectedBranches]);
  const selectedAttendantEvent = useMemo(() => events.find((event) => event.id === attendantEditorEventId) || null, [attendantEditorEventId, events]);
  const selectableAttendantOptionsForEvent = useMemo(() => {
    if (!selectedAttendantEvent) {
      return filteredAttendantOptions;
    }
    const selectedNames = new Set(selectedAttendantEvent.attendants || []);
    const visible = [...filteredAttendantOptions];
    attendantOptions.forEach((option) => {
      if (selectedNames.has(option.fullName) && !visible.some((item) => item.fullName === option.fullName)) {
        visible.push(option);
      }
    });
    return visible.sort((left, right) => left.fullName.localeCompare(right.fullName));
  }, [attendantOptions, filteredAttendantOptions, selectedAttendantEvent]);

  const yearEvents = useMemo(() => {
    return events.filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear));
  }, [events, selectedWorkspaceYear]);

  const newRequestCount = useMemo(() => yearEvents.reduce((total, event) => total + (event.status === 'Web Request' ? 1 : 0), 0), [yearEvents]);
  const hasNewRequests = newRequestCount > 0;

  // If the last remaining Web Request row gets its status changed away while
  // "New" mode is active, drop out of it automatically instead of leaving the
  // user stuck on a hidden toggle with nothing left to show.
  useEffect(() => {
    if (newOnlyMode && !hasNewRequests && loadedEventsYear === selectedWorkspaceYear) {
      setNewOnlyMode(false);
    }
  }, [newOnlyMode, hasNewRequests, loadedEventsYear, selectedWorkspaceYear]);

  // "New <year>" buttons: Web Request rows sitting on OTHER boards (a website
  // request for next year lands on next year's board - Johan, 2026-10-14).
  const otherYearNewRequests = useMemo(
    () => (webRequestCountsByYear || []).filter((entry) => entry.count > 0 && Number(entry.year) !== Number(selectedWorkspaceYear)),
    [webRequestCountsByYear, selectedWorkspaceYear]
  );
  const openNewRequestsForYear = (year) => {
    if (workspaceRecords !== undefined && !workspaceYears.includes(Number(year))) {
      openNotice(`There is no ${year} board yet, so these requests can't be shown. An admin can add it with "+ Add Year" in the year menu.`);
      return;
    }
    setFiltersOpen(false);
    setYearMenuOpen(false);
    setGroupFilterId('');
    setSelectedWorkspaceYear(Number(year));
    setNewOnlyMode(true);
  };

  const filteredEvents = useMemo(() => {
    // "New" is a temporary override: while it is pressed, search and every
    // filter are ignored (the badge counts ALL new web requests, so a filter
    // could otherwise leave "New 3" showing an empty board). Their state is
    // left untouched, so they apply again the moment New is released.
    if (newOnlyMode) {
      return yearEvents
        .filter((event) => event.status === 'Web Request')
        .sort((left, right) => sortEvents(left, right));
    }
    if (groupFilterId) {
      return yearEvents
        .filter((event) => event.bookingGroupId === groupFilterId)
        .sort((left, right) => sortEvents(left, right));
    }

    return [...yearEvents]
      .filter((event) => {
        if (!search.trim()) {
          return true;
        }
        const query = search.trim().toLowerCase();
        return event.name.toLowerCase().includes(query) || String(event.eventTitle || '').toLowerCase().includes(query);
      })
      .filter((event) => (selectedBranches.length ? event.branch.some((item) => selectedBranches.includes(item)) : true))
        .filter((event) => (selectedProducts.length ? event.products.some((item) => selectedProducts.includes(item)) : true))
        .filter((event) => (selectedStatuses.length ? selectedStatuses.includes(event.status) : true))
        .filter((event) => (selectedPayments.length ? selectedPayments.includes(event.paymentStatus) : true))
        .filter((event) => (selectedAttendants.length ? (event.attendants || []).some((item) => selectedAttendants.includes(item)) : true))
        .sort((left, right) => sortEvents(left, right));
  }, [yearEvents, search, newOnlyMode, groupFilterId, selectedAttendants, selectedBranches, selectedPayments, selectedProducts, selectedStatuses]);

  // Drop the linked-booking filter if its rows leave this board (unlinked, deleted, moved year).
  useEffect(() => {
    if (groupFilterId && !yearEvents.some((event) => event.bookingGroupId === groupFilterId)) {
      setGroupFilterId('');
    }
  }, [groupFilterId, yearEvents]);
  const groupFilterInfo = useMemo(() => {
    if (!groupFilterId) return null;
    const rows = yearEvents.filter((event) => event.bookingGroupId === groupFilterId);
    return { name: rows[0]?.name || 'Linked booking', count: rows.length };
  }, [groupFilterId, yearEvents]);

  const eventsByMonth = useMemo(() => {
    const grouped = Object.fromEntries(monthNames.map((month) => [month, []]));
    filteredEvents.forEach((event) => {
      grouped[getEventMonth(event)].push(event);
    });
    return grouped;
  }, [filteredEvents]);

  useEffect(() => {
    const isNarrowedView = Boolean(search.trim()) || newOnlyMode || Boolean(groupFilterId);
    if (!isNarrowedView) {
      if (searchCollapsedStateRef.current) {
        setCollapsedMonths(searchCollapsedStateRef.current);
        searchCollapsedStateRef.current = null;
      }
      return;
    }

    if (!searchCollapsedStateRef.current) {
      searchCollapsedStateRef.current = collapsedMonths;
    }

    const nextState = monthNames.reduce((accumulator, month) => {
      accumulator[month] = !(eventsByMonth[month] || []).length;
      return accumulator;
    }, {});
    const hasChanged = monthNames.some((month) => Boolean(collapsedMonths[month]) !== Boolean(nextState[month]));
    if (hasChanged) {
      setCollapsedMonths(nextState);
    }
  }, [collapsedMonths, eventsByMonth, search, newOnlyMode, groupFilterId]);

  const selectedEvent = useMemo(() => events.find((event) => event.id === selectedId) || null, [events, selectedId]);
  const editingUser = useMemo(() => users.find((user) => user.id === editingUserId) || null, [users, editingUserId]);
  const selectedAttendantManagerRecord = useMemo(
    () => attendantOptions.find((option) => option.fullName === attendantExpandedKey) || null,
    [attendantExpandedKey, attendantOptions]
  );
  const boardActivities = useMemo(() => (workspaceActivityEntries || []).slice().sort((left, right) => String(right.date).localeCompare(String(left.date))), [workspaceActivityEntries]);
  const selectedEventUpdates = useMemo(() => eventUpdateEntries || [], [eventUpdateEntries]);
  const selectedEventActivity = useMemo(() => eventActivityEntries || [], [eventActivityEntries]);
  const selectedEventFiles = useMemo(() => eventFileEntries || [], [eventFileEntries]);
  const selectedEventBooking = useMemo(() => eventBookingRecord || null, [eventBookingRecord]);
  const attendantManagerFiles = useQuery(
    api.attendants.listFiles,
    canAccessDashboard && attendantManagerOpen && selectedAttendantManagerRecord?.id
      ? { attendantId: selectedAttendantManagerRecord.id }
      : 'skip'
  );
  const commissionMonthEvents = useMemo(() => {
    if (!commissionDialog.isOpen || !commissionDialog.month) {
      return [];
    }
    return events
      .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
      .filter((event) => getEventMonth(event) === commissionDialog.month)
      .filter((event) => Array.isArray(event.attendants) && event.attendants.length > 0)
      .filter((event) => !hasUserAttendantBranchRestrictions || (event.attendants || []).some((name) => currentUserAssignedBranches.includes(attendantBranchMap[name] || '')))
      .sort((left, right) => sortEvents(left, right));
  }, [attendantBranchMap, commissionDialog.isOpen, commissionDialog.month, currentUserAssignedBranches, events, hasUserAttendantBranchRestrictions, selectedWorkspaceYear]);
  const commissionMonthOverrideMap = useMemo(() => {
    if (!Array.isArray(commissionMonthOverrideRecords)) {
      return {};
    }
    return commissionMonthOverrideRecords.reduce((accumulator, record) => {
      if (!accumulator[record.attendant]) {
        accumulator[record.attendant] = {};
      }
      accumulator[record.attendant][record.eventId] = {
        hoursPayable: record.hoursPayable || '',
        amount: record.amount || '',
        car: record.car || '',
        km: record.km || '',
        note: record.note || '',
      };
      return accumulator;
    }, {});
  }, [commissionMonthOverrideRecords]);
  const commissionAttendantNames = useMemo(
    () => Array.from(new Set(commissionMonthEvents.flatMap((event) => event.attendants || []).filter((name) => !hasUserAttendantBranchRestrictions || currentUserAssignedBranches.includes(attendantBranchMap[name] || '')))).sort((left, right) => left.localeCompare(right)),
    [attendantBranchMap, commissionMonthEvents, currentUserAssignedBranches, hasUserAttendantBranchRestrictions]
  );
  const commissionSummaryAttendantNames = useMemo(
    () => commissionAttendantNames.filter((name) => !attendantRecordMap[name]?.isFullTimeEmployee),
    [attendantRecordMap, commissionAttendantNames]
  );
  const commissionSheetEvents = useMemo(() => {
    if (!commissionDialog.attendant) {
      return [];
    }

    const isFullTimeEmployee = Boolean(currentCommissionAttendantRecord?.isFullTimeEmployee);
    if (!isFullTimeEmployee) {
      return commissionMonthEvents.filter((event) => (event.attendants || []).includes(commissionDialog.attendant));
    }

    const previousMonthName = getPreviousMonthName(commissionDialog.month);
    const currentYearEvents = events
      .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
      .filter((event) => Array.isArray(event.attendants) && event.attendants.includes(commissionDialog.attendant))
      .filter((event) => {
        const eventMonth = getEventMonth(event);
        return eventMonth === commissionDialog.month || eventMonth === previousMonthName;
      });
    const previousYearJanuaryEvents = commissionDialog.month === 'January' && Array.isArray(previousCommissionYearEvents)
      ? previousCommissionYearEvents
          .filter((event) => Array.isArray(event.attendants) && event.attendants.includes(commissionDialog.attendant))
          .filter((event) => getEventMonth(event) === 'December')
      : [];

    return [...currentYearEvents, ...previousYearJanuaryEvents].sort((left, right) => sortEvents(left, right));
  }, [commissionDialog.attendant, commissionDialog.month, commissionMonthEvents, currentCommissionAttendantRecord?.isFullTimeEmployee, events, previousCommissionYearEvents, selectedWorkspaceYear]);
  // A full-time January sheet starts on 26 December, and only the previous year's
  // query has those rows. Without them the sheet still looks finished, with the
  // pay understated, so it must say so and not export.
  const commissionSheetMissingDecember = commissionDialog.month === 'January'
    && Boolean(currentCommissionAttendantRecord?.isFullTimeEmployee)
    && (previousCommissionYearEvents === undefined || previousCommissionYearLoad.failing);
  const getCommissionOverrideForAttendant = useCallback((attendantName, eventId) => {
    if (commissionDialog.attendant === attendantName && commissionDialog.overrides[eventId]) {
      return commissionDialog.overrides[eventId];
    }
    return commissionMonthOverrideMap[attendantName]?.[eventId] || {};
  }, [commissionDialog.attendant, commissionDialog.overrides, commissionMonthOverrideMap]);
  const commissionRows = useMemo(() => {
    if (!commissionDialog.attendant) {
      return [];
    }
    const isFullTimeEmployee = Boolean(currentCommissionAttendantRecord?.isFullTimeEmployee);
    return commissionSheetEvents
      .filter((event) => isEventInCommissionPeriod(event, commissionDialog.month, selectedWorkspaceYear, commissionDialog.period, isFullTimeEmployee))
      .map((event) => {
        const automaticHoursPayable = getAutomaticCommissionHours(event, isFullTimeEmployee);
        const automaticAmount = calculateCommissionAmount(automaticHoursPayable, commissionRates);
        const routeBranchKey = (event.branch || []).find((branchKey) => canAutoCalculateCommissionRoute(event, branchAddressMap[branchKey]))
          || (event.branch || []).find((branchKey) => branchAddressMap[branchKey])
          || '';
        const override = getCommissionOverrideForAttendant(commissionDialog.attendant, event.id);
        const hoursPayable = override.hoursPayable === '' || override.hoursPayable === undefined
          ? automaticHoursPayable
          : parseCommissionHoursInput(override.hoursPayable);
        const amount = override.amount === '' || override.amount === undefined
          ? automaticAmount
          : Math.max(0, parseNumericCellValue(override.amount));
        const car = override.car === '' || override.car === undefined
          ? 0
          : Math.max(0, parseNumericCellValue(override.car));
        const km = override.km === '' || override.km === undefined
          ? 0
          : Math.max(0, Number(override.km) || 0);
        const note = override.note === undefined ? '' : String(override.note);
        return {
          id: event.id,
          eventName: event.name || 'Untitled event',
          eventTitle: event.eventTitle || '',
          eventLabel: event.eventTitle ? `${event.name || 'Untitled event'} - ${event.eventTitle}` : (event.name || 'Untitled event'),
          addressLabel: event.location || '',
          date: event.date,
          hours: event.hours || '0',
          times: getCommissionTimeText(event),
          hoursPayable,
          amount,
          car,
          km,
          location: event.location || '',
          locationLat: typeof event.locationLat === 'number' ? event.locationLat : null,
          locationLng: typeof event.locationLng === 'number' ? event.locationLng : null,
          canAutoCalculateKm: routeBranchKey ? canAutoCalculateCommissionRoute(event, branchAddressMap[routeBranchKey]) : false,
          routeBranchKey,
          travel: calculateCommissionTravel(km, commissionRates),
          note,
        };
      });
  }, [branchAddressMap, commissionDialog.attendant, commissionDialog.month, commissionDialog.period, commissionRates, commissionSheetEvents, currentCommissionAttendantRecord?.isFullTimeEmployee, getCommissionOverrideForAttendant, selectedWorkspaceYear]);
  const commissionTotals = useMemo(() => calculateCommissionTotals(commissionRows), [commissionRows]);
  const commissionSummaryRows = useMemo(() => {
    return commissionSummaryAttendantNames.map((attendantName) => {
      const rows = commissionMonthEvents
        .filter((event) => (event.attendants || []).includes(attendantName))
        .filter((event) => isEventInCommissionPeriod(event, commissionDialog.month, selectedWorkspaceYear, commissionDialog.period, false))
        .map((event) => {
          const override = getCommissionOverrideForAttendant(attendantName, event.id);
          const hoursPayable = override.hoursPayable === '' || override.hoursPayable === undefined
            ? getAutomaticCommissionHours(event, false)
            : Math.max(0, Number(override.hoursPayable) || 0);
          const amount = override.amount === '' || override.amount === undefined
            ? calculateCommissionAmount(hoursPayable, commissionRates)
            : Math.max(0, parseNumericCellValue(override.amount));
          const car = override.car === '' || override.car === undefined ? 0 : Math.max(0, parseNumericCellValue(override.car));
          const km = override.km === '' || override.km === undefined ? 0 : Math.max(0, Number(override.km) || 0);
          return { amount, car, travel: calculateCommissionTravel(km, commissionRates) };
        });
      const totals = rows.reduce((accumulator, row) => ({
        amount: accumulator.amount + row.amount,
        car: accumulator.car + row.car,
        travel: accumulator.travel + row.travel,
      }), { amount: 0, car: 0, travel: 0 });
      return {
        attendant: attendantName,
        total: totals.amount + totals.car + totals.travel,
      };
    }).sort((left, right) => right.total - left.total);
  }, [commissionDialog.month, commissionDialog.period, commissionMonthEvents, commissionRates, commissionSummaryAttendantNames, getCommissionOverrideForAttendant, selectedWorkspaceYear]);
  const turnoverRegionOptions = useMemo(
    () => [
      ...Object.entries(TURNOVER_HISTORY_DATA.sections)
        .filter(([value]) => !TURNOVER_LIVE_ONLY_REGIONS.some((option) => option.value === value))
        .map(([value, section]) => ({ value, label: section.label })),
      ...TURNOVER_LIVE_ONLY_REGIONS,
    ],
    []
  );
  const turnoverRows = useMemo(
    () => buildTurnoverRows(turnoverRegion, liveTurnoverRecords || {}, turnoverNetProfitPct),
    [turnoverRegion, liveTurnoverRecords, turnoverNetProfitPct]
  );
  useEffect(() => {
    if (!commissionRatesRecord) {
      return;
    }
    setCommissionRatesForm({
      twoHours: String(commissionRatesRecord.twoHours ?? DEFAULT_COMMISSION_RATES.twoHours),
      threeHours: String(commissionRatesRecord.threeHours ?? DEFAULT_COMMISSION_RATES.threeHours),
      fourHours: String(commissionRatesRecord.fourHours ?? DEFAULT_COMMISSION_RATES.fourHours),
      fiveHours: String(commissionRatesRecord.fiveHours ?? DEFAULT_COMMISSION_RATES.fiveHours),
      sixPlusHours: String(commissionRatesRecord.sixPlusHours ?? DEFAULT_COMMISSION_RATES.sixPlusHours),
      perKmRate: String(commissionRatesRecord.perKmRate ?? DEFAULT_COMMISSION_RATES.perKmRate),
    });
  }, [commissionRatesRecord]);
  useEffect(() => {
    if (!commissionDialog.isOpen || !commissionDialog.month || !commissionDialog.attendant || commissionOverrideRecords === undefined) {
      return;
    }
    const overrideKey = `${selectedWorkspaceYear}|${commissionDialog.month}|${commissionDialog.attendant}`;
    if (commissionOverridesLoadedKeyRef.current === overrideKey) {
      return;
    }
    const nextOverrides = Object.fromEntries(
      commissionOverrideRecords.map((record) => [
        record.eventId,
        {
          hoursPayable: record.hoursPayable || '',
          amount: record.amount || '',
          car: record.car || '',
          km: record.km || '',
          note: record.note || '',
        },
      ])
    );
    commissionOverridesLoadedKeyRef.current = overrideKey;
    setCommissionDialog((current) => {
      if (!current.isOpen || current.month !== commissionDialog.month || current.attendant !== commissionDialog.attendant) {
        return current;
      }
      return {
        ...current,
        overrides: nextOverrides,
      };
    });
  }, [commissionDialog.attendant, commissionDialog.isOpen, commissionDialog.month, commissionOverrideRecords, selectedWorkspaceYear]);
  useEffect(() => {
    if (!commissionDialog.isOpen || !currentCommissionAttendantRecord?.isFullTimeEmployee || commissionDialog.period === 'all') {
      return;
    }
    setCommissionDialog((current) => ({ ...current, period: 'all' }));
  }, [commissionDialog.isOpen, commissionDialog.period, currentCommissionAttendantRecord?.isFullTimeEmployee]);
  const savedLogisticsDayOrders = currentUser?.logisticsDayOrders && typeof currentUser.logisticsDayOrders === 'object'
    ? currentUser.logisticsDayOrders
    : {};
  const logisticsMonthEvents = useMemo(() => {
    if (!logisticsDialog.isOpen || !logisticsDialog.month) {
      return [];
    }
    return events
      .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
      .filter((event) => getEventMonth(event) === logisticsDialog.month)
      .filter((event) => event.status === 'In Progress' || event.status === 'Event Completed')
      .filter((event) => !hasUserAttendantBranchRestrictions || (event.branch || []).some((branchKey) => currentUserAssignedBranches.includes(branchKey)))
      .filter((event) => !(logisticsDialog.selectedBranches || []).length || (event.branch || []).some((branchKey) => (logisticsDialog.selectedBranches || []).includes(branchKey)))
      .sort((left, right) => sortEvents(left, right));
  }, [currentUserAssignedBranches, events, hasUserAttendantBranchRestrictions, logisticsDialog.isOpen, logisticsDialog.month, logisticsDialog.selectedBranches, selectedWorkspaceYear]);
  const logisticsRows = useMemo(() => {
    if (!logisticsDialog.selectedDate) {
      return [];
    }
    const selectedDateEvents = logisticsMonthEvents.filter((event) => event.date === logisticsDialog.selectedDate);
    const savedOrder = logisticsDialog.ordersByDate[logisticsDialog.selectedDate] || [];
    const orderLookup = new Map(savedOrder.map((eventId, index) => [eventId, index]));
    return selectedDateEvents
      .slice()
      .sort((left, right) => {
        const leftOrder = orderLookup.has(left.id) ? orderLookup.get(left.id) : Number.MAX_SAFE_INTEGER;
        const rightOrder = orderLookup.has(right.id) ? orderLookup.get(right.id) : Number.MAX_SAFE_INTEGER;
        if (leftOrder !== rightOrder) {
          return leftOrder - rightOrder;
        }
        return sortEvents(left, right);
      })
      .map((event, index) => {
        const timeRange = parseLogisticsTimeRange(event.hours);
        const barLeft = timeRange ? `${(timeRange.startMinutes / 1440) * 100}%` : '0%';
        const barWidth = timeRange ? `${Math.max(((timeRange.endMinutes - timeRange.startMinutes) / 1440) * 100, 1.5)}%` : '0%';
        const setupMinutes = timeRange ? Math.max(timeRange.startMinutes - 60, 0) : 0;
        const setupLeft = timeRange ? `${(setupMinutes / 1440) * 100}%` : '0%';
        const setupWidth = timeRange ? `${Math.max(((timeRange.startMinutes - setupMinutes) / 1440) * 100, 1.2)}%` : '0%';
        const palette = getLogisticsPalette(index);
        const visibleAttendants = (event.attendants || [])
          .filter((name) => !hasUserAttendantBranchRestrictions || currentUserAssignedBranches.includes(attendantBranchMap[name] || ''))
          .map((name) => getAttendantDisplayName(name));
        return {
          id: event.id,
          clientName: event.name || 'Untitled event',
          eventName: event.eventTitle || '',
          addressLabel: event.location || '',
          productLabel: (event.products || []).map((item) => productFullNames[item] || item).join(', ') || '-',
          productColor: (event.products || []).length ? (productStyles[(event.products || [])[0]]?.background || '#5b74b8') : '#60708b',
          attendantLabel: visibleAttendants.join(', ') || 'Unassigned',
          timelineLabel: event.hours || '-',
          timeRange,
          barLeft,
          barWidth,
          setupLeft,
          setupWidth,
          color: palette.background,
          textColor: palette.color,
        };
      });
  }, [attendantBranchMap, currentUserAssignedBranches, getAttendantDisplayName, hasUserAttendantBranchRestrictions, logisticsDialog.ordersByDate, logisticsDialog.selectedDate, logisticsMonthEvents, productFullNames, productStyles]);
  const highlightedRowId = dateEditor.eventId || branchEditorEventId || productEditorEventId || statusEditorEventId || managedSingleEditor.eventId || customOptionEditor.eventId || attendantEditorEventId || selectedId || activeRowId;
  const initials = currentUser ? `${currentUser.firstName?.[0] || ''}${currentUser.surname?.[0] || ''}`.toUpperCase() : 'SB';
  const nextWorkspaceYear = workspaceYears.length ? Math.max(...workspaceYears) + 1 : Number(selectedWorkspaceYear || new Date().getFullYear()) + 1;
  const selectedYearCompletedCount = events.filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear) && event.status === 'Event Completed').length;
  const mainNameSuggestions = useMemo(() => Array.from(new Set(events.map((event) => String(event.name || '').trim()).filter(Boolean))).sort((left, right) => left.localeCompare(right)), [events]);
  const hoursSuggestions = useMemo(() => Array.from(new Set(events.map((event) => String(event.hours || '').trim()).filter(Boolean))).sort((left, right) => left.localeCompare(right)), [events]);
  const timeSuggestions = useMemo(() => Array.from(new Set(events.map((event) => String(event.time || '').trim()).filter(Boolean))).sort((left, right) => left.localeCompare(right)), [events]);
  const orderedMonths = monthOrder.length === monthNames.length ? monthOrder : monthNames;
  const displayColumnLabel = (column) => column.isCustom ? column.label : (columnLabels[column.key] || column.label);
  const buildDefaultCustomFields = () => Object.fromEntries(customColumns.map((column) => [column.key, column.type === 'multiItem' ? [] : '']));
  const getRenderedColumnWidth = (column) => column.isCustom ? Math.max(84, customColumnWidths[column.key] || 0) : getColumnWidth(column);
  const boardColumnTemplate = [...visibleColumns.map((column) => `${getRenderedColumnWidth(column)}px`), '48px'].join(' ');
  const boardWidth = visibleColumns.reduce((total, column) => total + getRenderedColumnWidth(column), 0) + 48;

  const queueActivityLog = (payload, delay = 0) => {
    window.setTimeout(() => {
      void logActivityMutation(payload).catch((error) => {
        console.error('Failed to log activity', error);
      });
    }, delay);
  };

  const requestConfirmation = ({ title = 'Confirm action', message, confirmLabel = 'Confirm', tone = 'default' }) => new Promise((resolve) => {
    confirmResolverRef.current = resolve;
    setConfirmDialog({ isOpen: true, title, message, confirmLabel, tone });
  });

  const closeConfirmation = (didConfirm) => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(didConfirm);
      confirmResolverRef.current = null;
    }
    setConfirmDialog({ isOpen: false, title: '', message: '', confirmLabel: 'Confirm', tone: 'default' });
  };

  const openNotice = (message, title = 'Notice') => {
    setNoticeDialog({ isOpen: true, title, message });
  };

  const closeNotice = () => {
    setNoticeDialog({ isOpen: false, title: '', message: '' });
  };

  // True, with a notice, when a change has to wait for the board (see boardFailing
  // above). Call it before the handler changes anything: refused halfway, a renamed
  // label would be left on the server with its rows still carrying the old name.
  const refuseWhileBoardFailing = () => {
    if (boardFailingRef.current) {
      openNotice(BOARD_RECONNECTING_MESSAGE);
    }
    return boardFailingRef.current;
  };

  const buildBookingLinkUrl = (token) => {
    if (!token || typeof window === 'undefined') {
      return '';
    }
    return `${window.location.origin}/${token}`;
  };

  const copyBookingLink = async (token) => {
    const url = buildBookingLinkUrl(token);
    if (!url) {
      openNotice('Generate the booking link first.');
      return;
    }

    try {
      await navigator.clipboard.writeText(url);
      openNotice('Booking link copied to clipboard.');
    } catch (error) {
      console.error('Failed to copy booking link', error);
      openNotice('The booking link could not be copied right now.');
    }
  };

  const openBookingLink = (token) => {
    const url = buildBookingLinkUrl(token);
    if (!url) {
      openNotice('Generate the booking link first.');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const generateBookingLink = async () => {
    if (!selectedEvent) {
      return;
    }
    if (isPastEvent(selectedEvent)) {
      openNotice('Booking links are disabled for past events.');
      return;
    }

    try {
      const result = await generateBookingLinkMutation({ eventKey: selectedEvent.id });
      if (result?.token) {
        setDrawerTab('booking');
        openNotice('Booking link is ready for this event.');
      } else {
        openNotice('The booking link could not be generated.');
      }
    } catch (error) {
      console.error('Failed to generate booking link', error);
      if (String(error?.message || '').toLowerCase().includes('past events')) {
        openNotice('Booking links are disabled for past events.');
      } else {
        openNotice('The booking link could not be generated.');
      }
    }
  };

  const closeRenameDialog = () => {
    setRenameDialog({ isOpen: false, columnKey: '', value: '' });
  };

  useEffect(() => {
    if (!selectedId) {
      setDraftUpdate('');
      return;
    }
    setDraftUpdate(draftUpdatesByEvent[selectedId] || '');
  }, [draftUpdatesByEvent, selectedId]);

  const saveRenamedColumn = async () => {
    const trimmedLabel = renameDialog.value.trim();
    if (!trimmedLabel) {
      return;
    }
    if (customColumns.some((column) => column.key === renameDialog.columnKey)) {
      try {
        await renameCustomColumnMutation({ columnKey: renameDialog.columnKey, label: trimmedLabel });
      } catch (error) {
        console.error('Failed to rename custom column', error);
        window.alert('The column name could not be saved. Please try again.');
        return;
      }
      closeRenameDialog();
      return;
    }
    try {
      await updateStaticColumnLabelMutation({ columnKey: renameDialog.columnKey, label: trimmedLabel });
    } catch (error) {
      console.error('Failed to rename static column', error);
      window.alert('The column name could not be saved. Please try again.');
      return;
    }
    closeRenameDialog();
  };

  const setEventRowRef = (eventId, node) => {
    if (node) {
      eventRowRefs.current.set(eventId, node);
      return;
    }

    eventRowRefs.current.delete(eventId);
  };

  useLayoutEffect(() => {
    const pendingAnchor = pendingDateAnchorRef.current;
    if (!pendingAnchor) {
      const pendingNewEvent = pendingNewEventFocusRef.current;
      if (!pendingNewEvent) {
        return;
      }

      const surface = boardSurfaceRef.current;
      const row = eventRowRefs.current.get(pendingNewEvent.eventId);
      if (!surface || !row) {
        pendingNewEventFocusRef.current = null;
        return;
      }

      const surfaceRect = surface.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const currentOffset = rowRect.top - surfaceRect.top;
      const desiredOffset = Math.max(72, Math.min(surface.clientHeight * 0.22, 140));
      surface.scrollTop += currentOffset - desiredOffset;

      const nameInput = row.querySelector('.inline-name');
      if (nameInput instanceof HTMLInputElement) {
        window.requestAnimationFrame(() => {
          nameInput.focus();
          nameInput.select();
        });
      }

      pendingNewEventFocusRef.current = null;
      return;
    }

    const surface = boardSurfaceRef.current;
    const row = eventRowRefs.current.get(pendingAnchor.eventId);
    if (!surface || !row) {
      pendingDateAnchorRef.current = null;
      return;
    }

    const surfaceRect = surface.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const currentOffset = rowRect.top - surfaceRect.top;
    surface.scrollTop += currentOffset - pendingAnchor.offsetTop;
    pendingDateAnchorRef.current = null;
  }, [events, selectedWorkspaceYear]);

  useEffect(() => {
    if (showProfileModal && currentUser) {
      setProfileForm({
        firstName: currentUser.firstName || '',
        surname: currentUser.surname || '',
        designation: currentUser.designation || '',
        email: currentUser.email || '',
        role: formatRole(currentUser.role || ''),
        profilePic: currentUser.profilePic || '',
        theme: currentUser.theme === 'dark' ? 'dark' : 'light',
        assignedBranches: Array.isArray(currentUser.assignedBranches) ? currentUser.assignedBranches : [],
      });
    }
  }, [showProfileModal, currentUser]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const theme = currentUser?.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [currentUser?.theme]);

  useEffect(() => {
    if (!clerkUser) {
      userSyncKeyRef.current = '';
      return;
    }

    const email = clerkUser.primaryEmailAddress?.emailAddress || '';
    if (!email) {
      return;
    }

    let pendingRegistration = null;
    try {
      const stored = window.sessionStorage.getItem(PENDING_REGISTRATION_KEY);
      pendingRegistration = stored ? JSON.parse(stored) : null;
    } catch {
      pendingRegistration = null;
    }

    const normalizedPendingEmail = String(pendingRegistration?.email || '').trim().toLowerCase();
    const matchesPendingRegistration = !normalizedPendingEmail || normalizedPendingEmail === email.trim().toLowerCase();
    const pendingFirstName = matchesPendingRegistration ? String(pendingRegistration?.firstName || '').trim() : '';
    const pendingSurname = matchesPendingRegistration ? String(pendingRegistration?.surname || '').trim() : '';
    const pendingDesignation = matchesPendingRegistration ? String(pendingRegistration?.designation || '').trim() : '';

    if (matchesPendingRegistration && (pendingFirstName || pendingSurname || pendingDesignation)) {
      void clerkUser.update({
        firstName: clerkUser.firstName || pendingFirstName || undefined,
        lastName: clerkUser.lastName || pendingSurname || undefined,
        unsafeMetadata: {
          ...(clerkUser.unsafeMetadata || {}),
          ...(pendingDesignation ? { designation: pendingDesignation } : {}),
        },
      }).catch((error) => {
        console.error('Failed to sync pending Clerk profile fields', error);
      });
    }

      const hasClerkMismatch = currentUser && currentUser.clerkId && currentUser.clerkId !== clerkUser.id;

      if (currentUser && !hasClerkMismatch) {
        userSyncKeyRef.current = clerkUser.id;
        if (matchesPendingRegistration) {
          window.sessionStorage.removeItem(PENDING_REGISTRATION_KEY);
        }
        return;
    }

    if (userSyncKeyRef.current === clerkUser.id) {
      return;
    }

    userSyncKeyRef.current = clerkUser.id;
    void syncCurrentUser({
        email,
        firstName: clerkUser.firstName || pendingFirstName || 'New',
        surname: clerkUser.lastName || pendingSurname || 'User',
        designation: String(clerkUser.unsafeMetadata?.designation || pendingDesignation || ''),
        profilePic: clerkUser.imageUrl || '',
        theme: 'light',
      }).catch((error) => {
        console.error('Failed to sync current user', error);
        userSyncKeyRef.current = '';
      });
  }, [clerkUser, currentUser, syncCurrentUser]);


  useEffect(() => {
    eventsRef.current = events;
  }, [events]);

  // `events` starts out as the sample rows from seedData.js. That lasts a moment
  // on a normal load, but they must not sit on the board looking like real
  // bookings, or get saved as if they were, while a first load keeps failing.
  useEffect(() => {
    if (boardFailing && loadedEventsYear === null) {
      eventsRef.current = [];
      setEvents([]);
    }
  }, [boardFailing, loadedEventsYear]);

  useEffect(() => {
    // While failing, liveEvents is an old snapshot. Merging it when a save lock
    // expires would roll this user's own saved edit back on screen.
    if (liveEvents === undefined || boardFailing) {
      return;
    }

    const now = Date.now();
    const localById = new Map(eventsRef.current.map((event) => [event.id, event]));
    const remoteIds = new Set();
    const mergedEvents = [];

    for (const [eventId, lock] of eventSyncLocksRef.current.entries()) {
      if (!lock.pending && lock.expiresAt <= now) {
        eventSyncLocksRef.current.delete(eventId);
      }
    }

    liveEvents.forEach((event) => {
      remoteIds.add(event.id);
      const lock = eventSyncLocksRef.current.get(event.id);
      if (lock?.deleted) {
        return;
      }
      if (lock && localById.has(event.id)) {
        mergedEvents.push(localById.get(event.id));
        return;
      }
      mergedEvents.push({ ...event });
    });

    eventSyncLocksRef.current.forEach((lock, eventId) => {
      if (!lock.deleted && !remoteIds.has(eventId) && localById.has(eventId)) {
        mergedEvents.push(localById.get(eventId));
      }
    });

    eventsSeededRef.current = true;
    eventsRef.current = mergedEvents;
    setEvents(mergedEvents);
    setLoadedEventsYear(selectedWorkspaceYearRef.current);

    if (remergeTick < 0) {
      return undefined;
    }
    let nextExpiry = Number.POSITIVE_INFINITY;
    eventSyncLocksRef.current.forEach((lock) => {
      if (!lock.pending && !lock.deleted && lock.expiresAt > now && lock.expiresAt < nextExpiry) {
        nextExpiry = lock.expiresAt;
      }
    });
    if (!Number.isFinite(nextExpiry)) {
      return undefined;
    }
    const timer = window.setTimeout(() => setRemergeTick((tick) => tick + 1), nextExpiry - now + 50);
    return () => window.clearTimeout(timer);
  }, [boardFailing, liveEvents, remergeTick]);

  useEffect(() => {
    if (!canAccessDashboard || liveEvents === undefined || hasAnyEvents === undefined || hasAnyEvents || eventsSeededRef.current) {
      return;
    }

    eventsSeededRef.current = true;
    void seedInitialEvents().catch((error) => {
      console.error('Failed to seed initial events', error);
      eventsSeededRef.current = false;
    });
  }, [canAccessDashboard, hasAnyEvents, liveEvents, seedInitialEvents]);

  useEffect(() => {
    if (!canAccessDashboard || liveLabelOptions === undefined || labelsSeededRef.current) {
      return;
    }

    const hasAccountOptions = liveLabelOptions.some((option) => option.columnKey === 'accounts');
    if (liveLabelOptions.length && hasAccountOptions) {
      return;
    }

    labelsSeededRef.current = true;
    void seedInitialLabels().catch((error) => {
      console.error('Failed to seed initial labels', error);
      labelsSeededRef.current = false;
    });
  }, [canAccessDashboard, liveLabelOptions, seedInitialLabels]);

  useEffect(() => {
    if (!canAccessDashboard || !currentUser || currentUser.role !== 'admin' || !customColumnRecords || customColumnTypeFixRef.current) {
      return;
    }

    const targetColumn = customColumnRecords.find((column) => column.label.trim().toUpperCase() === 'TEMPLATE DESIGN' && column.type === 'multiItem');
    if (!targetColumn) {
      return;
    }

    customColumnTypeFixRef.current = true;
    void convertCustomColumnToSingleItemMutation({ columnKey: targetColumn.columnKey }).catch((error) => {
      console.error('Failed to convert TEMPLATE DESIGN to single item', error);
      customColumnTypeFixRef.current = false;
    });
  }, [canAccessDashboard, currentUser, customColumnRecords, convertCustomColumnToSingleItemMutation]);

  useEffect(() => {
    if (liveLabelOptions === undefined) {
      return;
    }

    const byColumn = liveLabelOptions.reduce((accumulator, option) => {
      accumulator[option.columnKey] = [...(accumulator[option.columnKey] || []), option];
      return accumulator;
    }, {});
    const sortByOrder = (left, right) => left.order - right.order;
    const sortByNameThenOrder = (left, right) => left.name.localeCompare(right.name) || sortByOrder(left, right);

    const branch = (byColumn.branch || []).slice().sort(sortByNameThenOrder).map((option) => ({
      abbreviation: option.abbreviation || option.optionKey,
      fullName: option.name,
      color: option.color,
      email: option.email || '',
      address: option.address || '',
      addressPlaceId: option.addressPlaceId || '',
      addressLat: typeof option.addressLat === 'number' ? option.addressLat : null,
      addressLng: typeof option.addressLng === 'number' ? option.addressLng : null,
    }));
    const products = (byColumn.products || []).slice().sort(sortByNameThenOrder).map((option) => ({ optionKey: option.optionKey, abbreviation: option.abbreviation || abbreviateLabel(option.name || option.optionKey), fullName: sanitizeProductLabel(option.name), color: option.color }));
    const status = (byColumn.status || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color }));
    const attendants = (byColumn.attendants || []).slice().sort(sortByNameThenOrder).map((option) => ({
      id: option.id,
      fullName: option.name,
      displayName: option.displayName || option.name,
      firstName: option.firstName || '',
      lastName: option.lastName || '',
      cellNumber: option.cellNumber || '',
      branchKey: option.branchKey || '',
      address: option.address || '',
      addressPlaceId: option.addressPlaceId || '',
      addressLat: typeof option.addressLat === 'number' ? option.addressLat : null,
      addressLng: typeof option.addressLng === 'number' ? option.addressLng : null,
      vehicleMake: option.vehicleMake || '',
      vehicleColor: option.vehicleColor || '',
      vehicleNumberPlate: option.vehicleNumberPlate || '',
      isFullTimeEmployee: Boolean(option.isFullTimeEmployee),
    }));

    if (branch.length) setBranchOptions(branch);
    if (products.length) setProductOptions(products);
    if (status.length) setStatusOptions(status);
    if (attendants.length) setAttendantOptions(attendants);

    setManagedSingleOptions((current) => ({
      paymentStatus: (byColumn.paymentStatus || []).length ? (byColumn.paymentStatus || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.paymentStatus,
      accounts: (byColumn.accounts || []).length ? (byColumn.accounts || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.accounts,
      vinyl: (byColumn.vinyl || []).length ? (byColumn.vinyl || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.vinyl,
      gsAi: (byColumn.gsAi || []).length ? (byColumn.gsAi || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.gsAi,
      imagesSent: (byColumn.imagesSent || []).length ? (byColumn.imagesSent || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.imagesSent,
      snappic: (byColumn.snappic || []).length ? (byColumn.snappic || []).slice().sort(sortByNameThenOrder).map((option) => ({ name: option.name, color: option.color })) : current.snappic,
    }));
  }, [liveLabelOptions]);

  useEffect(() => {
    if (workspaceYears.length && !workspaceYears.includes(selectedWorkspaceYear)) {
      // A board that doesn't exist: open this year's board (or the nearest
      // earlier one), never the oldest board in the list.
      const thisYear = new Date().getFullYear();
      const fallback = workspaceYears.includes(thisYear)
        ? thisYear
        : [...workspaceYears].reverse().find((year) => year <= thisYear) ?? workspaceYears[workspaceYears.length - 1];
      setSelectedWorkspaceYear(fallback);
    }
  }, [workspaceYears, selectedWorkspaceYear]);

  useEffect(() => {
    if (editingUser) {
      setManagedUserForm({
        firstName: editingUser.firstName || '',
        surname: editingUser.surname || '',
        designation: editingUser.designation || '',
        email: editingUser.email || '',
        role: editingUser.role || 'user',
        profilePic: editingUser.profilePic || '',
        isApproved: Boolean(editingUser.isApproved),
        assignedBranches: Array.isArray(editingUser.assignedBranches) ? editingUser.assignedBranches : [],
      });
    }
  }, [editingUser]);

  useEffect(() => {
    if (!adminMenuColumn) {
      return undefined;
    }

    const closeMenu = () => setAdminMenuColumn(null);
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('scroll', closeMenu, true);

    return () => {
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('scroll', closeMenu, true);
    };
  }, [adminMenuColumn]);

  useEffect(() => {
    if (!profileMenuOpen) {
      return undefined;
    }
    const closeMenu = () => setProfileMenuOpen(false);
    const closeOnEscape = (event) => { if (event.key === 'Escape') closeMenu(); };
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!yearMenuOpen) {
      return undefined;
    }
    const closeMenu = () => setYearMenuOpen(false);
    const closeOnEscape = (event) => { if (event.key === 'Escape') closeMenu(); };
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [yearMenuOpen]);

  const persistLabelOption = (
    columnKey,
    optionKey,
    name,
    abbreviation,
    color,
    order,
    branchKey = '',
    email = '',
    address = '',
    addressPlaceId = '',
    addressLat = null,
    addressLng = null
  ) => {
      void upsertLabelOptionMutation({ columnKey, optionKey, name, abbreviation: abbreviation || '', color, order, branchKey, email, address, addressPlaceId, addressLat, addressLng }).catch((error) => {
        console.error('Failed to persist label option', error);
      });
    };

  const removeLabelOption = (columnKey, optionKey) => {
    void removeLabelOptionMutation({ columnKey, optionKey }).catch((error) => {
      console.error('Failed to delete label option', error);
    });
  };

  // saveOptions: TYPING_SAVE for free typing in a board cell (see
  // boardSaveScheduler.js); anything else is saved after 250 ms as before.
  const persistEvent = (event, saveOptions) => {
    const nextPersistVersion = (eventPersistVersionsRef.current.get(event.id) || 0) + 1;
    eventPersistVersionsRef.current.set(event.id, nextPersistVersion);

    // Linked bookings keep the quick 250 ms save for typing too: the server copies shared
    // fields to the sibling rows, and a sibling's full-row save sent just after a delayed
    // one could put the old value back.
    const scheduleOptions = event.bookingGroupId ? undefined : saveOptions;
    boardSaveScheduler.schedule(event.id, () => {
      const applyStatusToGroup = pendingGroupStatusRef.current.has(event.id);
      pendingGroupStatusRef.current.delete(event.id);
      const applySnappicToGroup = pendingGroupSnappicRef.current.has(event.id);
      pendingGroupSnappicRef.current.delete(event.id);
      // Quote/invoice numbers read from a PDF can land on this row while the
      // save waits; take them from the row as it is now, or this older copy
      // would blank them again (Reddford House, 5 Nov 2026).
      const latestEvent = eventsRef.current.find((candidate) => candidate.id === event.id);
      const eventToSave = latestEvent
        ? { ...event, quoteNumber: latestEvent.quoteNumber, invoiceNumber: latestEvent.invoiceNumber, exVatAuto: latestEvent.exVatAuto }
        : event;
      // Only the fields edited here since the last save go to the server. No
      // record (a retry after a reload, say) means the whole row, as before.
      const dirtyFields = dirtyEventFieldsRef.current.get(event.id);
      dirtyEventFieldsRef.current.delete(event.id);
      const changedFields = dirtyFields && !dirtyFields.has('*') ? [...dirtyFields] : null;
      void upsertEventMutation({
        event: serializeEventForConvex(eventToSave),
        ...(changedFields ? { changedFields } : {}),
        ...(applyStatusToGroup ? { applyStatusToGroup: true } : {}),
        ...(applySnappicToGroup ? { applySnappicToGroup: true } : {}),
      })
        .then(() => {
          if (eventPersistVersionsRef.current.get(event.id) !== nextPersistVersion) {
            return;
          }
          eventSyncLocksRef.current.set(event.id, {
            expiresAt: Date.now() + 2000,
            deleted: false,
            pending: false,
          });
          setSaveFailures((current) => (current.some((failure) => failure.eventId === event.id) ? current.filter((failure) => failure.eventId !== event.id) : current));
        })
        .catch((error) => {
          console.error('Failed to persist event', error);
          // The edit was not saved: its fields still need sending on the retry.
          if (dirtyFields) {
            const stillDirty = dirtyEventFieldsRef.current.get(event.id) || new Set();
            dirtyFields.forEach((field) => stillDirty.add(field));
            dirtyEventFieldsRef.current.set(event.id, stillDirty);
          }
          if (eventPersistVersionsRef.current.get(event.id) !== nextPersistVersion) {
            return;
          }
          // Keep the unsaved edit on screen (pending lock) until the user
          // retries or discards it, and tell them - never revert silently.
          eventSyncLocksRef.current.set(event.id, {
            expiresAt: Number.MAX_SAFE_INTEGER,
            deleted: false,
            pending: true,
          });
          const reason = String(error?.data || error?.message || error || '').replace(/^\[CONVEX[^\]]*\]\s*/i, '').replace(/^Uncaught Error:\s*/i, '').split('\n')[0].slice(0, 160);
          setSaveFailures((current) => [
            ...current.filter((failure) => failure.eventId !== event.id),
            { eventId: event.id, name: event.name || 'Untitled event', reason },
          ]);
        });
    }, scheduleOptions);
  };

  useEffect(() => {
    // Typed edits still waiting for their save go out as soon as the tab is
    // hidden, the page is closed or reloaded, or the board unmounts. Closing
    // or reloading also asks "Leave site?" while one is waiting, so the save
    // can finish (Convex's own prompt cannot see it yet).
    const flushAll = () => boardSaveScheduler.flushAll();
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') {
        flushAll();
      }
    };
    const flushBeforeLeaving = (unloadEvent) => {
      flushBeforeUnload(boardSaveScheduler, unloadEvent);
    };
    window.addEventListener('beforeunload', flushBeforeLeaving);
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      window.removeEventListener('beforeunload', flushBeforeLeaving);
      window.removeEventListener('pagehide', flushAll);
      document.removeEventListener('visibilitychange', flushWhenHidden);
      flushAll();
    };
  }, [boardSaveScheduler]);

  const retryFailedSave = (eventId) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const localEvent = eventsRef.current.find((candidate) => candidate.id === eventId);
    if (!localEvent) {
      setSaveFailures((current) => current.filter((failure) => failure.eventId !== eventId));
      return;
    }
    persistEvent(localEvent);
  };

  const discardFailedSave = (eventId) => {
    eventSyncLocksRef.current.delete(eventId);
    dirtyEventFieldsRef.current.delete(eventId);
    setSaveFailures((current) => current.filter((failure) => failure.eventId !== eventId));
    const remoteEvent = (liveEvents || []).find((candidate) => candidate.id === eventId);
    if (remoteEvent) {
      const nextEvents = eventsRef.current.map((candidate) => (candidate.id === eventId ? { ...remoteEvent } : candidate));
      eventsRef.current = nextEvents;
      setEvents(nextEvents);
    }
  };

  const replaceEvents = (updater, saveOptions) => {
    const previousEvents = eventsRef.current;
    const nextEvents = updater(previousEvents);
    const previousById = new Map(previousEvents.map((event) => [event.id, event]));
    const nextIds = new Set(nextEvents.map((event) => event.id));
    const changedEvents = [];

    nextEvents.forEach((event) => {
      const previousEvent = previousById.get(event.id);
      const hasChanged = !previousEvent || JSON.stringify(previousEvent) !== JSON.stringify(event);
      if (hasChanged) {
        changedEvents.push(event);
        const dirty = dirtyEventFieldsRef.current.get(event.id) || new Set();
        if (previousEvent) {
          changedEventFieldsForSave(previousEvent, event).forEach((field) => dirty.add(field));
        } else {
          dirty.add('*');
        }
        dirtyEventFieldsRef.current.set(event.id, dirty);
        eventSyncLocksRef.current.set(event.id, { expiresAt: Number.POSITIVE_INFINITY, deleted: false, pending: true });
      }
    });

    previousEvents.forEach((event) => {
      if (!nextIds.has(event.id)) {
        eventSyncLocksRef.current.set(event.id, { expiresAt: Number.POSITIVE_INFINITY, deleted: true, pending: true });
      }
    });

    eventsRef.current = nextEvents;
    setEvents(nextEvents);

    changedEvents.forEach((event) => {
      persistEvent(event, saveOptions);
    });

    previousEvents.forEach((event) => {
      if (!nextIds.has(event.id)) {
        boardSaveScheduler.cancel(event.id);
        dirtyEventFieldsRef.current.delete(event.id);
        const nextPersistVersion = (eventPersistVersionsRef.current.get(event.id) || 0) + 1;
        eventPersistVersionsRef.current.set(event.id, nextPersistVersion);
        const nextDeleteVersion = (eventDeleteVersionsRef.current.get(event.id) || 0) + 1;
        eventDeleteVersionsRef.current.set(event.id, nextDeleteVersion);
        void removeEventMutation({ eventId: event.id })
          .then(() => {
            if (eventDeleteVersionsRef.current.get(event.id) !== nextDeleteVersion) {
              return;
            }
            eventSyncLocksRef.current.set(event.id, {
              expiresAt: Date.now() + 300000,
              deleted: true,
              pending: false,
            });
          })
          .catch((error) => {
            console.error('Failed to delete event', error);
            if (eventDeleteVersionsRef.current.get(event.id) !== nextDeleteVersion) {
              return;
            }
            eventSyncLocksRef.current.delete(event.id);
          });
      }
    });
  };

  const updateEvent = (eventId, updater, saveOptions) => {
    // Board cells are already read-only while failing (canEdit); this catches the
    // rest, like a picker that was open when it started. The linked-row choices
    // go too, or the row's next save would apply a change that never happened.
    if (refuseWhileBoardFailing()) {
      pendingGroupStatusRef.current.delete(eventId);
      pendingGroupSnappicRef.current.delete(eventId);
      return;
    }
    replaceEvents((current) => current.map((event) => (event.id === eventId ? updater(event) : event)), saveOptions);
  };

  const updateEventField = (eventId, key, value, saveOptions) => {
    updateEvent(eventId, (event) => ({ ...event, [key]: value }), saveOptions);
  };

  const updateEventLocationText = (eventId, value, saveOptions) => {
    updateEvent(eventId, (event) => {
      const nextLocation = String(value || '');
      const currentLocation = String(event.location || '');
      const shouldPreserveLocationMeta =
        nextLocation.trim() !== '' &&
        nextLocation.trim() === currentLocation.trim() &&
        (Boolean(event.locationPlaceId) ||
          typeof event.locationLat === 'number' ||
          typeof event.locationLng === 'number');

      return {
        ...event,
        location: nextLocation,
        locationPlaceId: shouldPreserveLocationMeta ? event.locationPlaceId : '',
        locationLat: shouldPreserveLocationMeta ? event.locationLat : null,
        locationLng: shouldPreserveLocationMeta ? event.locationLng : null,
      };
    }, saveOptions);
  };

  const applyEventLocation = (eventId, nextLocation) => {
    updateEvent(eventId, (event) => ({
      ...event,
      location: nextLocation.location || '',
      locationPlaceId: nextLocation.locationPlaceId || '',
      locationLat: typeof nextLocation.locationLat === 'number' ? nextLocation.locationLat : null,
      locationLng: typeof nextLocation.locationLng === 'number' ? nextLocation.locationLng : null,
    }));
  };

  const updateEventCustomField = (eventId, key, value, saveOptions) => {
    updateEvent(eventId, (event) => ({
      ...event,
      customFields: { ...(event.customFields || {}), [key]: value },
    }), saveOptions);
  };


  const openDrawer = (eventId) => {
    setActiveRowId(eventId);
    setSelectedId(eventId);
    setDrawerTab('updates');
    setDrawerOpen(true);
    setDraftUpdate(draftUpdatesByEvent[eventId] || '');
  };

  const openEventById = (eventId) => {
    const eventRecord = eventsRef.current.find((event) => event.id === eventId);
    if (!eventRecord) {
      return;
    }
    const monthName = getEventMonth(eventRecord);
    setCollapsedMonths((current) => ({ ...current, [monthName]: false }));
    openDrawer(eventId);
    window.setTimeout(() => {
      eventRowRefs.current.get(eventId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    setSelectedId('');
  };
  const saveQuickUpdate = async () => {
    if (!selectedEvent || !draftUpdate.trim()) {
      return;
    }

    const nextBody = draftUpdate.trim();
    setDraftUpdate('');
    setDraftUpdatesByEvent((current) => ({ ...current, [selectedEvent.id]: '' }));

    try {
      await addEventUpdateMutation({ eventKey: selectedEvent.id, body: nextBody });
    } catch (error) {
      console.error('Failed to save update', error);
      setDraftUpdate(nextBody);
      setDraftUpdatesByEvent((current) => ({ ...current, [selectedEvent.id]: nextBody }));
    }
  };

  const openEventFilePicker = () => {
    eventFileInputRef.current?.click();
  };

  const openAttendantFilePicker = (fileCategory) => {
    setPendingAttendantFileCategory(fileCategory);
    attendantFileInputRef.current?.click();
  };

  // Reads the quote/invoice number out of an uploaded PDF and saves it on the
  // event. Runs ONE at a time per browser tab: parallel calls hitting a cold
  // Convex Node helper wedged it (2026-09-18) and numbers silently stopped
  // pulling through. A failure is surfaced in the Files tab with a Retry.
  const runPdfNumberExtraction = (job) => {
    const markFailed = () => setPdfReadFailures((current) => [
      ...current.filter((item) => item.storageId !== job.storageId),
      { ...job, retrying: false },
    ]);
    const task = pdfExtractionQueueRef.current.then(async () => {
      setPdfReadFailures((current) => current.map((item) => (item.storageId === job.storageId ? { ...item, retrying: true } : item)));
      try {
        const result = await extractUploadedDocumentNumber({ eventKey: job.eventKey, storageId: job.storageId, name: job.name, contentType: job.contentType, fileUrl: job.fileUrl });
        if (!result?.processed) {
          if (result?.reason === 'storage_fetch_failed' || result?.reason === 'missing_storage_url') {
            // The file was saved a moment ago; give storage a second and try once more before bothering the user.
            if (!job.retriedOnce) {
              await new Promise((resolve) => window.setTimeout(resolve, 1500));
              void runPdfNumberExtraction({ ...job, retriedOnce: true });
              return;
            }
            markFailed();
            return;
          }
          // Read fine, just not a quote/invoice (or no number in it) - not an error.
          setPdfReadFailures((current) => current.filter((item) => item.storageId !== job.storageId));
          return;
        }
        const patch = { eventKey: job.eventKey };
        if (result.documentType) patch.documentType = result.documentType;
        if (result.documentNumber) patch.documentNumber = result.documentNumber;
        if (result.exVatAuto !== undefined && result.exVatAuto !== null && result.exVatAuto !== '') patch.exVatAuto = result.exVatAuto;
        if (patch.documentType || patch.documentNumber || patch.exVatAuto !== undefined) {
          // Put the numbers into THIS tab's copy of the row as soon as the PDF is
          // read, not after the save: the save only resolves once the whole board
          // has re-run (seconds on a busy day), and a status change made in that
          // gap saved the old copy and wiped the numbers (Reddford House + 21
          // other rows, Oct-Nov 2026). The lock stops a board push from before
          // the save putting the blank copy back meanwhile.
          const applyNumbersLocally = (values) => {
            const nextEvents = eventsRef.current.map((event) => (event.id === job.eventKey
              ? { ...event, quoteNumber: values.quoteNumber ?? event.quoteNumber, invoiceNumber: values.invoiceNumber ?? event.invoiceNumber, exVatAuto: values.exVatAuto ?? event.exVatAuto }
              : event));
            eventsRef.current = nextEvents;
            setEvents(nextEvents);
          };
          const readLock = { expiresAt: Number.POSITIVE_INFINITY, deleted: false, pending: true };
          if (!eventSyncLocksRef.current.has(job.eventKey)) {
            eventSyncLocksRef.current.set(job.eventKey, readLock);
          }
          applyNumbersLocally({
            quoteNumber: patch.documentType === 'quote' ? patch.documentNumber : undefined,
            invoiceNumber: patch.documentType === 'invoice' ? patch.documentNumber : undefined,
            exVatAuto: patch.exVatAuto,
          });
          try {
            const saved = await applyExtractedPdfDataMutation(patch);
            if (saved) {
              applyNumbersLocally(saved);
            }
          } finally {
            // Hand the row back to the board, unless an edit has taken the lock since.
            if (eventSyncLocksRef.current.get(job.eventKey) === readLock) {
              eventSyncLocksRef.current.set(job.eventKey, { expiresAt: Date.now() + 2000, deleted: false, pending: false });
              setRemergeTick((tick) => tick + 1);
            }
          }
        }
        setPdfReadFailures((current) => current.filter((item) => item.storageId !== job.storageId));
      } catch (error) {
        console.error('Failed to extract document number', error);
        markFailed();
      }
    });
    pdfExtractionQueueRef.current = task;
    return task;
  };

  const uploadEventFile = async (file) => {
    if (!selectedEvent || !file) {
      return;
    }

    try {
      const uploadUrl = await generateEventFileUploadUrl({});
      const uploadResult = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });

      if (!uploadResult.ok) {
        throw new Error('Upload failed');
      }

      const { storageId } = await uploadResult.json();
      const savedFile = await saveUploadedEventFile({
        eventKey: selectedEvent.id,
        storageId,
        name: file.name,
        contentType: file.type || '',
        sizeLabel: formatFileSize(file.size),
      });
      if ((file.type || '').toLowerCase().includes('pdf') || /\.pdf$/i.test(file.name)) {
        void runPdfNumberExtraction({
          eventKey: selectedEvent.id,
          storageId,
          name: file.name,
          contentType: file.type || '',
          fileUrl: savedFile?.url || '',
        });
      }
    } catch (error) {
      console.error('Failed to upload file', error);
      window.alert('The file could not be uploaded. Please try again.');
    }
  };

  const handleEventFileSelection = async (changeEvent) => {
    const files = Array.from(changeEvent.target.files || []);
    try {
      for (const file of files) {
        await uploadEventFile(file);
      }
    } finally {
      changeEvent.target.value = '';
    }
  };

  const handleFileDrop = async (dropEvent) => {
    dropEvent.preventDefault();
    setIsFileDropActive(false);
    const files = Array.from(dropEvent.dataTransfer?.files || []);
    for (const file of files) {
      await uploadEventFile(file);
    }
  };

  const deleteEventFile = async (fileId) => {
    const shouldDelete = await requestConfirmation({ title: 'Delete file', message: 'Delete this file?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete) {
      return;
    }

    try {
      await removeUploadedEventFile({ fileId });
      setPreviewFile((current) => (current?.id === fileId ? null : current));
    } catch (error) {
      console.error('Failed to delete file', error);
      window.alert('The file could not be deleted. Please try again.');
    }
  };

  const openEventFilePreview = (file) => {
    if (!file?.url) {
      return;
    }
    setPreviewFile(file);
  };

  const closeEventFilePreview = () => {
    setPreviewFile(null);
  };

  const openLocationPreview = (eventOrLocation) => {
    const latitude = typeof eventOrLocation?.locationLat === 'number' ? eventOrLocation.locationLat : null;
    const longitude = typeof eventOrLocation?.locationLng === 'number' ? eventOrLocation.locationLng : null;
    if (latitude == null || longitude == null) {
      return;
    }

    setLocationPreview({
      title: eventOrLocation.name || 'Event location',
      address: eventOrLocation.location || '',
      locationLat: latitude,
      locationLng: longitude,
    });
  };

  const closeLocationPreview = () => {
    setLocationPreview(null);
  };

  const shareLocationPreview = async () => {
    if (!locationPreview) {
      return;
    }
    const url = buildGoogleMapsExternalUrl(locationPreview);
    const shareData = {
      title: locationPreview.title || 'Location',
      text: locationPreview.address || locationPreview.title || 'Location',
      url,
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        openNotice('Google Maps link copied to clipboard.');
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.error('Failed to share location preview', error);
        openNotice('Unable to share this location right now.');
      }
    }
  };

  const makeDuplicateDraft = (source) => ({
    eventTitle: source.eventTitle || '',
    date: source.date || '',
    branch: (source.branch || [])[0] || '',
    location: source.location || '',
    locationPlaceId: source.locationPlaceId || '',
    locationLat: typeof source.locationLat === 'number' ? source.locationLat : null,
    locationLng: typeof source.locationLng === 'number' ? source.locationLng : null,
    hours: source.hours || '',
    time: source.time || '',
    products: source.products || [],
    productQuantities: source.productQuantities || {},
  });

  const duplicateEvent = async (eventId) => {
    setDupDateEditor(null);
    setDuplicateDialog({ isOpen: true, eventId, step: 'reason', rows: [], single: null, saving: false });
  };

  const closeDuplicateDialog = () => {
    setDupDateEditor(null);
    setDuplicateDialog({ isOpen: false, eventId: '', step: 'reason', rows: [], single: null, saving: false });
  };
  const duplicateSourceEvent = duplicateDialog.isOpen ? events.find((event) => event.id === duplicateDialog.eventId) || null : null;

  const openDuplicateStep = (step) => {
    setDupDateEditor(null);
    setDuplicateDialog((current) => {
      const source = events.find((event) => event.id === current.eventId);
      if (!source) return current;
      if (step === 'single') return { ...current, step, single: current.single || makeDuplicateDraft(source) };
      return { ...current, step };
    });
  };

  // Johan (2026-10-09): the date must NOT move on by itself. Most extra rows are
  // other regions on the same day, and a silently shifted date is an easy slip
  // for the admin team. A new row copies the previous one exactly.
  const addLinkedRowDraft = () => {
    setDuplicateDialog((current) => {
      const source = events.find((event) => event.id === current.eventId);
      if (!source) return current;
      const last = current.rows[current.rows.length - 1];
      const base = last ? { ...last } : makeDuplicateDraft(source);
      return { ...current, rows: [...current.rows, base] };
    });
  };

  // patch is an object or a function of the current draft row (the location
  // text handler needs the row to decide whether to keep the map pin).
  const patchDuplicateDraft = (target, index, patch) => {
    const apply = (row) => ({ ...row, ...(typeof patch === 'function' ? patch(row) : patch) });
    setDuplicateDialog((current) => (target === 'single'
      ? { ...current, single: apply(current.single || {}) }
      : { ...current, rows: current.rows.map((row, i) => (i === index ? apply(row) : row)) }));
  };

  const duplicateLocationTextPatch = (row, value) => {
    const next = String(value || '');
    const keepMeta = next.trim() !== '' && next.trim() === String(row.location || '').trim();
    return {
      location: next,
      locationPlaceId: keepMeta ? row.locationPlaceId || '' : '',
      locationLat: keepMeta ? row.locationLat : null,
      locationLng: keepMeta ? row.locationLng : null,
    };
  };

  const removeLinkedRowDraft = (index) => {
    setDuplicateDialog((current) => ({ ...current, rows: current.rows.filter((_, i) => i !== index) }));
  };

  const duplicateAllowPastDates = Boolean(duplicateSourceEvent) && (currentUser?.role === 'admin' || isPastEvent(duplicateSourceEvent));

  const applyDuplicateDate = () => {
    if (!dupDateEditor) return;
    if (dupDateEditor.value) patchDuplicateDraft(dupDateEditor.target, dupDateEditor.index, { date: dupDateEditor.value });
    setDupDateEditor(null);
  };

  const renderDuplicateDraftCells = (target, index, row) => <>
    <td><input className="text-input dup-input" value={row.eventTitle || ''} placeholder="Event name" onChange={(e) => patchDuplicateDraft(target, index, { eventTitle: e.target.value })} /></td>
    <td><button className="text-input dup-input dup-date-button" type="button" title={row.date || 'Pick date'} onClick={() => setDupDateEditor({ target, index, value: row.date || '' })}><span>{formatDateDisplay(row.date) || 'Pick date'}</span>{row.date ? <small>{String(row.date).slice(0, 4)}</small> : null}<span className="dup-date-icon" aria-hidden="true">&#9662;</span></button></td>
    <td><DupBranchPicker value={row.branch || ''} options={branchOptions || []} styles={branchStyles} fullNames={branchFullNames} onChange={(abbreviation) => patchDuplicateDraft(target, index, { branch: abbreviation })} /></td>
    <td><LocationInputField className="text-input dup-input dup-location" value={row.location || ''} placeholder="Start typing address" onTextChange={(nextValue) => patchDuplicateDraft(target, index, (current) => duplicateLocationTextPatch(current, nextValue))} onPlaceSelect={(place) => patchDuplicateDraft(target, index, { location: place.location || '', locationPlaceId: place.locationPlaceId || '', locationLat: typeof place.locationLat === 'number' ? place.locationLat : null, locationLng: typeof place.locationLng === 'number' ? place.locationLng : null })} hasCoordinates={typeof row.locationLat === 'number' && typeof row.locationLng === 'number'} /></td>
    <td><AutocompleteTextInput className="text-input dup-input dup-short" value={row.hours || ''} suggestions={hoursSuggestions} minMenuWidth={140} placeholder="e.g. 5 Hrs" onChange={(nextValue) => patchDuplicateDraft(target, index, { hours: nextValue })} /></td>
    <td><AutocompleteTextInput className="text-input dup-input dup-short" value={row.time || ''} suggestions={timeSuggestions} minMenuWidth={160} placeholder="10:00 - 15:00" onChange={(nextValue) => patchDuplicateDraft(target, index, { time: nextValue })} /></td>
  </>;

  const runCreateLinkedRows = async () => {
    const source = duplicateSourceEvent;
    if (!source || !duplicateDialog.rows.length) return;
    const rows = duplicateDialog.rows.map((row) => ({
      date: row.date,
      branch: row.branch ? [row.branch] : (source.branch || []),
      eventTitle: row.eventTitle || '',
      location: row.location || '',
      locationPlaceId: row.locationPlaceId || '',
      locationLat: typeof row.locationLat === 'number' ? row.locationLat : null,
      locationLng: typeof row.locationLng === 'number' ? row.locationLng : null,
      hours: row.hours || '',
      time: row.time || '',
      products: row.products || [],
      productQuantities: row.productQuantities || {},
    }));
    if (rows.some((row) => !/^\d{4}-\d{2}-\d{2}$/.test(row.date))) {
      openNotice('Every row needs a date.');
      return;
    }
    setDuplicateDialog((current) => ({ ...current, saving: true }));
    try {
      const result = await createLinkedRowsMutation({ sourceEventKey: source.id, rows });
      closeDuplicateDialog();
      openNotice(`${result.createdEventKeys.length} linked ${result.createdEventKeys.length === 1 ? 'row' : 'rows'} added. Shared details stay in sync across the booking; Excl JC starts at 0 on the new rows.`, 'Linked booking');
    } catch (error) {
      console.error('Failed to create linked rows', error);
      setDuplicateDialog((current) => ({ ...current, saving: false }));
      openNotice(String(error?.data || error?.message || 'The rows could not be created right now.'));
    }
  };

  const runDuplicateEvent = async (includeDrawerInfo) => {
    const source = duplicateSourceEvent;
    const draft = duplicateDialog.single;
    if (!source) {
      closeDuplicateDialog();
      return;
    }
    if (draft && draft.date && !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
      openNotice('Please pick a valid date for the new event.');
      return;
    }
    const overrides = draft ? {
      eventTitle: draft.eventTitle || '',
      date: draft.date || '',
      branch: draft.branch ? [draft.branch] : (source.branch || []),
      location: draft.location || '',
      locationPlaceId: draft.locationPlaceId || '',
      locationLat: typeof draft.locationLat === 'number' ? draft.locationLat : null,
      locationLng: typeof draft.locationLng === 'number' ? draft.locationLng : null,
      hours: draft.hours || '',
      time: draft.time || '',
    } : undefined;
    setDuplicateDialog((current) => ({ ...current, saving: true }));
    try {
      const clonedEvent = await cloneEventMutation({
        sourceEventKey: source.id,
        includeDrawerInfo,
        overrides,
      });
      closeDuplicateDialog();
      if (clonedEvent && clonedEvent.workspaceYear && clonedEvent.workspaceYear !== selectedWorkspaceYear) {
        openNotice(`The new event was created on the ${clonedEvent.workspaceYear} board (its date falls in ${clonedEvent.workspaceYear}).`, 'Duplicated');
        return;
      }
      if (clonedEvent) {
        setEvents((current) => {
          const index = current.findIndex((event) => event.id === source.id);
          let next;
          if (index === -1) {
            next = [...current, clonedEvent];
          } else {
            next = [...current];
            next.splice(index + 1, 0, clonedEvent);
          }
          eventsRef.current = next;
          return next;
        });
      }
    } catch (error) {
      console.error('Failed to duplicate event', error);
      setDuplicateDialog((current) => ({ ...current, saving: false }));
      openNotice('The event could not be duplicated right now.');
    }
  };

  const handleAttendantFileSelection = async (changeEvent) => {
    const file = changeEvent.target.files?.[0];
    const selectedAttendant = selectedAttendantManagerRecord;
    const fileCategory = pendingAttendantFileCategory;
    try {
      if (!file || !selectedAttendant?.id || !fileCategory) {
        return;
      }
      const uploadUrl = await generateEventFileUploadUrl({});
      const uploadResult = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      if (!uploadResult.ok) {
        throw new Error('Upload failed');
      }
      const { storageId } = await uploadResult.json();
      await saveAttendantFileMutation({
        attendantId: selectedAttendant.id,
        storageId,
        name: file.name,
        fileCategory,
        contentType: file.type || '',
        sizeLabel: formatFileSize(file.size),
      });
    } catch (error) {
      console.error('Failed to upload attendant file', error);
      openNotice('The attendant file could not be uploaded right now.');
    } finally {
      setPendingAttendantFileCategory('');
      changeEvent.target.value = '';
    }
  };

  const deleteAttendantFile = async (fileId) => {
    const shouldDelete = await requestConfirmation({ title: 'Delete attendant file', message: 'Delete this attendant file?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete) {
      return;
    }
    try {
      await removeAttendantFileMutation({ fileId });
    } catch (error) {
      console.error('Failed to delete attendant file', error);
      openNotice('The attendant file could not be deleted right now.');
    }
  };

  const deleteEvent = async (eventId) => {
    const eventRecord = eventsRef.current.find((event) => event.id === eventId);
    if (eventRecord && CONFIRMED_STATUSES.includes(eventRecord.status)) {
      openNotice(`${eventRecord.name || 'This booking'} is ${eventRecord.status}, so it can't be deleted. If the booking is not going ahead, change its status back to Quote Sent first. An admin will be notified of that change.`, 'This booking cannot be deleted');
      return;
    }
    if (eventRecord && isPastEvent(eventRecord) && currentUser?.role !== 'admin') {
      openNotice('Only admins can delete past events.');
      return;
    }
    const deleteLabel = eventRecord
      ? [eventRecord.name || 'Untitled event', formatDateDisplay(eventRecord.date), (eventRecord.branch || []).join('/'), eventRecord.status].filter(Boolean).join(' · ')
      : 'this event';
    const shouldDelete = await requestConfirmation({ title: 'Delete event', message: `Delete ${deleteLabel}? This can't be undone, and an admin will be notified.`, confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete) {
      return;
    }
    const deletedEvent = eventsRef.current.find((event) => event.id === eventId);
    if (deletedEvent) {
      queueActivityLog({
        workspaceYear: deletedEvent.workspaceYear || selectedWorkspaceYear,
        eventName: deletedEvent.name || 'Untitled event',
        text: 'Deleted event.',
      });
    }
    replaceEvents((current) => current.filter((event) => event.id !== eventId));
    if (selectedId === eventId) {
      closeDrawer();
    }
  };

  const addBlankEvent = (monthName) => {
    if (currentUser?.role !== 'admin' && isPastMonth(monthName, selectedWorkspaceYear)) {
      openNotice('Only admins can add events in the past.');
      return;
    }
    const newEvent = {
      ...eventDefaults,
      id: createEventKey(),
      date: '',
      draftMonth: monthName,
      workspaceYear: selectedWorkspaceYear,
      customFields: buildDefaultCustomFields(),
      activity: [],
    };
    replaceEvents((current) => [...current, newEvent]);
    pendingNewEventFocusRef.current = { eventId: newEvent.id };
    queueActivityLog({
      workspaceYear: selectedWorkspaceYear,
      eventKey: newEvent.id,
      eventName: newEvent.name || 'Untitled event',
      text: `Added blank event line for ${monthName}.`,
    }, 500);
    clearFilters({ includeSearch: true });
    setCollapsedMonths((current) => ({ ...current, [monthName]: false }));
  };

  const openDateEditor = (eventItem, columnKey = 'date') => {
    setActiveRowId(eventItem.id);
    const monthName = getEventMonth(eventItem);
    const defaultMonthIndex = Math.max(monthNames.indexOf(monthName), 0) + 1;
    const currentValue = columnKey === 'date' ? eventItem.date : (eventItem.customFields || {})[columnKey];
    const defaultValue = currentValue || (selectedWorkspaceYear + '-' + String(defaultMonthIndex).padStart(2, '0') + '-01');
    setDateEditor({ eventId: eventItem.id, columnKey, value: defaultValue });
  };

  const closeDateEditor = () => {
    setDateEditor({ eventId: '', columnKey: 'date', value: '' });
  };

  const applyEventDate = async (eventId, nextDateValue, columnKey = 'date') => {
    // updateEvent would refuse the date too, but only after this function had made
    // that year's board, and it would still jump there, away from the row.
    if (refuseWhileBoardFailing()) {
      closeDateEditor();
      return;
    }
    const surface = boardSurfaceRef.current;
    const row = eventRowRefs.current.get(eventId);
    if (surface && row) {
      pendingDateAnchorRef.current = {
        eventId,
        offsetTop: row.getBoundingClientRect().top - surface.getBoundingClientRect().top,
      };
    }

    if (!nextDateValue) {
      setDateEditor({ eventId: '', columnKey: 'date', value: '' });
      return;
    }
    const nextDate = new Date(nextDateValue);
    const nextYear = nextDate.getFullYear();
    const nextMonthName = monthNames[nextDate.getMonth()];
    const hasWorkspace = workspaceYears.includes(nextYear);

    if (!hasWorkspace) {
      const shouldCreate = await requestConfirmation({ title: 'Create workspace', message: 'Create ' + nextYear + ' board/workspace for this date?', confirmLabel: 'Create' });
      if (!shouldCreate) {
        return;
      }
      if (refuseWhileBoardFailing()) {
        closeDateEditor();
        return;
      }
      await ensureWorkspaceYear({ year: nextYear });
    }

    if (columnKey !== 'date') {
      updateEventCustomField(eventId, columnKey, nextDateValue);
      setDateEditor({ eventId: '', columnKey: 'date', value: '' });
      return;
    }

    updateEvent(eventId, (event) => ({
      ...event,
      date: nextDateValue,
      workspaceYear: nextYear,
      draftMonth: nextMonthName,
    }));
    setCollapsedMonths((current) => ({ ...current, [nextMonthName]: false }));
    setSelectedWorkspaceYear(nextYear);
    setDateEditor({ eventId: '', columnKey: 'date', value: '' });
  };

  const handleAddEvent = (submitEvent) => {
    submitEvent.preventDefault();
    const fallbackDraftMonth =
      eventForm.draftMonth ||
      orderedMonths.find((month) => !collapsedMonths[month]) ||
      monthNames[new Date().getMonth()];
    const newEvent = {
      ...eventDefaults,
      id: createEventKey(),
      name: eventForm.name,
      eventTitle: eventForm.eventTitle || '',
      date: eventForm.date,
      draftMonth: eventForm.date ? monthNames[new Date(eventForm.date).getMonth()] : fallbackDraftMonth,
      workspaceYear: eventForm.date ? new Date(eventForm.date).getFullYear() : selectedWorkspaceYear,
      hours: eventForm.hours,
      branch: [...(eventForm.branch || [])],
      products: [...(eventForm.products || [])],
      status: eventForm.status,
      location: eventForm.location,
      locationPlaceId: eventForm.locationPlaceId || '',
      locationLat: typeof eventForm.locationLat === 'number' ? eventForm.locationLat : null,
      locationLng: typeof eventForm.locationLng === 'number' ? eventForm.locationLng : null,
      paymentStatus: eventForm.paymentStatus,
      accounts: eventForm.accounts,
      quoteNumber: eventForm.quoteNumber || '',
      invoiceNumber: eventForm.invoiceNumber || '',
      exVatAuto: eventForm.exVatAuto || '',
      vinyl: eventForm.vinyl,
      gsAi: eventForm.gsAi,
      imagesSent: eventForm.imagesSent,
      snappic: eventForm.snappic,
      attendants: [...(eventForm.attendants || [])],
      exVat: eventForm.exVat,
      packageOnly: eventForm.packageOnly,
      notes: eventForm.notes || '',
      customFields: buildDefaultCustomFields(),
      updates: [],
      files: [],
      activity: [],
    };
    replaceEvents((current) => [newEvent, ...current]);
    queueActivityLog({
      workspaceYear: newEvent.workspaceYear || selectedWorkspaceYear,
      eventKey: newEvent.id,
      eventName: newEvent.name || 'Untitled event',
      text: 'Created event.',
    }, 500);
    clearFilters({ includeSearch: true });
    setCollapsedMonths((current) => ({
      ...current,
      [newEvent.draftMonth || monthNames[new Date().getMonth()]]: false,
    }));
    setShowAddModal(false);
    setEventForm({ ...eventDefaults });
    openDrawer(newEvent.id);
  };

  const handleCreateWorkspace = async (submitEvent) => {
    submitEvent?.preventDefault?.();
    if (!currentUser || !['admin', 'manager'].includes(currentUser.role)) {
      return;
    }
    if (creatingWorkspaceRef.current) {
      return;
    }
    creatingWorkspaceRef.current = true;
    setCreatingWorkspace(true);
    try {
      const createdWorkspace = await createNextWorkspaceYear({});
      setSelectedWorkspaceYear(createdWorkspace.year);
      setShowWorkspaceModal(false);
    } catch (error) {
      console.error('Failed to add year', error);
      openNotice('The year could not be added right now. Please try again in a moment.');
    } finally {
      creatingWorkspaceRef.current = false;
      setCreatingWorkspace(false);
    }
  };

  const openExportDialog = ({ scope, month = '', monthItems = [] }) => {
    if (!currentUser || (scope === 'workspace' && currentUser.role !== 'admin')) {
      return;
    }

    const sheets = scope === 'month'
      ? [{ name: month, events: monthItems }]
      : monthNames
          .map((monthName) => ({ name: monthName, events: eventsByMonth[monthName] || [] }))
          .filter((sheet) => sheet.events.length > 0);

    setExportDialog({
      isOpen: true,
      title: scope === 'month' ? `Export ${month}` : `Export ${selectedWorkspaceYear}`,
      filename: scope === 'month'
        ? `selfiebox-events-${selectedWorkspaceYear}-${month.toLowerCase()}.xlsx`
        : `selfiebox-events-${selectedWorkspaceYear}.xlsx`,
      scope,
      sheets,
      selectedKeys: visibleColumns.map((column) => column.key),
    });
  };

  const toggleExportColumn = (columnKey) => {
    setExportDialog((current) => ({
      ...current,
      selectedKeys: current.selectedKeys.includes(columnKey)
        ? current.selectedKeys.filter((key) => key !== columnKey)
        : [...current.selectedKeys, columnKey],
    }));
  };

  const runExport = async () => {
    if (!exportDialog.selectedKeys.length) {
      openNotice('Please select at least one column to export.');
      return;
    }

    const exportColumns = visibleColumns.filter((column) => exportDialog.selectedKeys.includes(column.key));
    const workbookBuffer = await buildWorkbookXlsxBuffer({
      sheets: exportDialog.sheets.map((sheet) => ({
        name: sheet.name,
        rows: sheet.events.map((event) => exportColumns.map((column) => buildExportCell(column, event, {
          branchFullNames,
          productFullNames,
          branchStyles,
          productStyles,
          statusStyles,
          managedSingleStyles,
          attendantStyles,
          customItemStyles,
        }))),
      })),
      columns: exportColumns.map((column) => ({
        key: column.key,
        label: displayColumnLabel(column),
        width: getRenderedColumnWidth(column),
      })),
    });

    downloadWorkbookFile(exportDialog.filename, workbookBuffer);
    setExportDialog({ isOpen: false, title: '', filename: '', scope: 'workspace', sheets: [], selectedKeys: [] });
  };

  const exportWorkspaceToExcel = () => {
      if (!currentUser || currentUser.role !== 'admin') {
        return;
      }
      openExportDialog({ scope: 'workspace' });
    };

  const exportMonthToExcel = (month, monthItems) => {
      if (!currentUser || !canAccessDashboard) {
        return;
      }
      openExportDialog({ scope: 'month', month, monthItems });
    };

  const openCommissionDialog = (month) => {
    if (!currentUser || !['admin', 'manager'].includes(currentUser.role)) {
      return;
    }
    const monthEvents = events
      .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
      .filter((event) => getEventMonth(event) === month);
    const attendantsForMonth = Array.from(new Set(monthEvents.flatMap((event) => event.attendants || []))).sort((left, right) => left.localeCompare(right));
    setCommissionDialog({
      isOpen: true,
      month,
      attendant: attendantsForMonth[0] || '',
      period: 'all',
      overrides: {},
    });
  };

  const openInfoPage = (tab) => {
    if (!currentUser || currentUser.role !== 'admin') {
      return;
    }
    setStatsInitialTab(tab || 'turnover');
    setShowWebsiteStats(true);
  };

  const exportTurnoverToExcel = async () => {
    // Without this year's figures the totals would come from history only.
    if (liveTurnoverRecords === undefined || liveTurnoverRecords === null) {
      openNotice(liveTurnoverRecords === null ? 'This year\'s figures could not be loaded. Press Refresh, then export.' : 'This year\'s figures are still loading. Please export in a moment.');
      return;
    }
    if (!turnoverRows.length) {
      openNotice('There is no turnover data to export for this selection yet.');
      return;
    }

    const workbookBuffer = await buildWorkbookXlsxBuffer({
      sheets: [
        {
          name: `Turnover ${turnoverRegionOptions.find((option) => option.value === turnoverRegion)?.label || 'History'}`,
          rows: turnoverRows.map((row) => [
            { value: row.label },
            ...TURNOVER_HISTORY_DATA.months.map((month) => ({ value: row.rowType === 'diffPct' ? formatTurnoverGrowthPct(row.months[month]) : row.months[month] ?? '' })),
            { value: row.total ?? '' },
            { value: row.growthPctDisplay },
            { value: row.growthRand ?? '' },
            { value: row.nettProfit ?? '' },
            { value: row.noEvents ?? '' },
          ]),
        },
      ],
      columns: [
        { key: 'year', label: 'Year', width: 90 },
        ...TURNOVER_HISTORY_DATA.months.map((month) => ({ key: month, label: TURNOVER_MONTH_LABELS[month] || month, width: 112 })),
        { key: 'total', label: 'Total', width: 112 },
        { key: 'growthPct', label: 'Growth %', width: 104 },
        { key: 'growthRand', label: 'Growth R', width: 112 },
        { key: 'nettProfit', label: 'NETT PROF', width: 112 },
        { key: 'noEvents', label: 'No Events', width: 98 },
      ],
    });

    downloadWorkbookFile(
      `turnover-history-${sanitizeFilenamePart(turnoverRegionOptions.find((option) => option.value === turnoverRegion)?.label || 'history')}.xlsx`,
      workbookBuffer
    );
  };

  const closeCommissionDialog = () => {
    commissionOverridesLoadedKeyRef.current = '';
    commissionOverrideSaveTimeoutsRef.current.forEach((timeoutId) => {
      window.clearTimeout(timeoutId);
    });
    commissionOverrideSaveTimeoutsRef.current.clear();
    setShowCommissionRatesModal(false);
    setShowCommissionSnapshotsModal(false);
    setShowChangelogModal(false);
    setCommissionDialog({
      isOpen: false,
      month: '',
      attendant: '',
      period: 'all',
      overrides: {},
    });
  };

  const updateCommissionOverride = (eventId, field, value) => {
    setCommissionDialog((current) => ({
      ...current,
      overrides: {
        ...current.overrides,
        [eventId]: {
          ...(current.overrides[eventId] || {}),
          [field]: value,
        },
      },
    }));
    if (!commissionDialog.month || !commissionDialog.attendant) {
      return;
    }
    const currentOverride = commissionDialog.overrides[eventId] || {};
    const nextOverride = {
      ...currentOverride,
      [field]: value,
    };
    const pendingTimeout = commissionOverrideSaveTimeoutsRef.current.get(eventId);
    if (pendingTimeout) {
      window.clearTimeout(pendingTimeout);
    }
    const timeoutId = window.setTimeout(() => {
      commissionOverrideSaveTimeoutsRef.current.delete(eventId);
      void saveCommissionOverrideMutation({
        month: commissionDialog.month,
        year: selectedWorkspaceYear,
        attendant: commissionDialog.attendant,
        eventId,
        hoursPayable: String(nextOverride.hoursPayable ?? ''),
        amount: String(nextOverride.amount ?? ''),
        car: String(nextOverride.car ?? ''),
        km: String(nextOverride.km ?? ''),
        note: String(nextOverride.note ?? ''),
      }).catch((error) => {
        console.error('Failed to save commission override', error);
        openNotice('The commission changes could not be saved right now.');
      });
    }, field === 'note' ? 500 : 250);
    commissionOverrideSaveTimeoutsRef.current.set(eventId, timeoutId);
  };

  const autoCalculateCommissionKm = async (row) => {
    if (!row?.id) {
      return;
    }
    if (!row.canAutoCalculateKm) {
      const branchLabel = row.routeBranchKey ? (branchFullNames[row.routeBranchKey] || row.routeBranchKey) : 'the branch';
      openNotice(`A branch address and event map location are both needed before ${branchLabel} can auto-calculate the travel distance.`);
      return;
    }
    try {
      const routeOrigin = row.routeBranchKey ? branchAddressMap[row.routeBranchKey] : null;
      const nextKm = await calculateCommissionRoundTripKm({
        location: row.location,
        locationLat: row.locationLat,
        locationLng: row.locationLng,
      }, routeOrigin);
      updateCommissionOverride(row.id, 'km', String(nextKm));
    } catch (error) {
      console.error('Failed to auto-calculate commission KM', error);
      openNotice('The driving distance could not be calculated right now.');
    }
  };

  const openCommissionRatesModal = () => {
    setCommissionRatesForm({
      twoHours: String(commissionRates.twoHours),
      threeHours: String(commissionRates.threeHours),
      fourHours: String(commissionRates.fourHours),
      fiveHours: String(commissionRates.fiveHours),
      sixPlusHours: String(commissionRates.sixPlusHours),
      perKmRate: String(commissionRates.perKmRate),
    });
    setShowCommissionRatesModal(true);
  };

  const saveCommissionRates = async () => {
    try {
      await saveCommissionRatesMutation({
        twoHours: Math.max(0, parseNumericCellValue(commissionRatesForm.twoHours)),
        threeHours: Math.max(0, parseNumericCellValue(commissionRatesForm.threeHours)),
        fourHours: Math.max(0, parseNumericCellValue(commissionRatesForm.fourHours)),
        fiveHours: Math.max(0, parseNumericCellValue(commissionRatesForm.fiveHours)),
        sixPlusHours: Math.max(0, parseNumericCellValue(commissionRatesForm.sixPlusHours)),
        perKmRate: Math.max(0, parseNumericCellValue(commissionRatesForm.perKmRate)),
      });
      setShowCommissionRatesModal(false);
      openNotice('Commission rates saved.');
    } catch (error) {
      console.error('Failed to save commission rates', error);
      openNotice('The commission rates could not be saved right now.');
    }
  };

  const openLogisticsDialog = (month) => {
    if (!currentUser || !['admin', 'manager'].includes(currentUser.role)) {
      return;
    }
    const monthEvents = events
      .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
      .filter((event) => getEventMonth(event) === month)
      .filter((event) => event.status === 'In Progress' || event.status === 'Event Completed')
      .sort((left, right) => sortEvents(left, right));
    const initialDate = monthEvents[0]?.date || buildMonthDateKey(month, selectedWorkspaceYear, 1);
    const initialIds = monthEvents.filter((event) => event.date === initialDate).map((event) => event.id);
    const initialOrdersByDate = { ...savedLogisticsDayOrders };
    if (initialDate && !initialOrdersByDate[initialDate]) {
      initialOrdersByDate[initialDate] = initialIds;
    }
    setLogisticsDialog({
      isOpen: true,
      month,
      selectedDate: initialDate,
      selectedBranches: currentUserAssignedBranches.length ? currentUserAssignedBranches : branchAbbreviations,
      ordersByDate: initialOrdersByDate,
    });
  };

  const closeLogisticsDialog = async () => {
    const ordersToSave = logisticsDialog.ordersByDate || {};
    setDraggedLogisticsRowId('');
    setDragOverLogisticsRowId('');
    setLogisticsDialog({
      isOpen: false,
      month: '',
      selectedDate: '',
      selectedBranches: [],
      ordersByDate: {},
    });
    if (!currentUser) {
      return;
    }
    try {
      await updateLogisticsDayOrdersMutation({
        logisticsDayOrders: ordersToSave,
      });
    } catch (error) {
      console.error('Failed to save logistics order', error);
      openNotice('The logistics order could not be saved right now.');
    }
  };

  const changeLogisticsDay = (direction) => {
    setLogisticsDialog((current) => {
      if (!current.selectedDate || !current.month) {
        return current;
      }
      const nextDate = shiftMonthDate(current.selectedDate, current.month, selectedWorkspaceYear, direction);
      if (!nextDate) {
        return current;
      }
      const nextDayIds = events
        .filter((event) => (event.date ? new Date(event.date).getFullYear() === selectedWorkspaceYear : event.workspaceYear === selectedWorkspaceYear))
        .filter((event) => getEventMonth(event) === current.month)
        .filter((event) => event.status === 'In Progress' || event.status === 'Event Completed')
        .filter((event) => event.date === nextDate)
        .sort((left, right) => sortEvents(left, right))
        .map((event) => event.id);
      return {
        ...current,
        selectedDate: nextDate,
        ordersByDate: current.ordersByDate[nextDate]
          ? current.ordersByDate
          : { ...current.ordersByDate, [nextDate]: nextDayIds },
      };
    });
  };

  const handleLogisticsRowDrop = (targetEventId) => {
    if (!draggedLogisticsRowId || draggedLogisticsRowId === targetEventId) {
      setDraggedLogisticsRowId('');
      setDragOverLogisticsRowId('');
      return;
    }
    setLogisticsDialog((current) => {
      if (!current.selectedDate) {
        return current;
      }
      const fallbackOrder = logisticsRows.map((row) => row.id);
      const nextOrder = [...((current.ordersByDate[current.selectedDate] || fallbackOrder))];
      const fromIndex = nextOrder.indexOf(draggedLogisticsRowId);
      const toIndex = nextOrder.indexOf(targetEventId);
      if (fromIndex < 0 || toIndex < 0) {
        return current;
      }
      const [moved] = nextOrder.splice(fromIndex, 1);
      nextOrder.splice(toIndex, 0, moved);
      return {
        ...current,
        ordersByDate: {
          ...current.ordersByDate,
          [current.selectedDate]: nextOrder,
        },
      };
    });
    setDraggedLogisticsRowId('');
    setDragOverLogisticsRowId('');
  };

  const exportCommissionSheet = async () => {
    if (!commissionDialog.month || !commissionDialog.attendant) {
      openNotice('Please choose an attendant first.');
      return;
    }
    if (commissionSheetMissingDecember) {
      openNotice(`${COMMISSION_DECEMBER_MISSING_MESSAGE} Please export it again in a moment.`);
      return;
    }
    if (!commissionRows.length) {
      openNotice('There are no commission line items for this selection.');
      return;
    }
    try {
      const { blob, fileName } = await exportCommissionPdf({
        month: commissionDialog.month,
        year: selectedWorkspaceYear,
        period: commissionDialog.period,
        attendant: commissionDialog.attendant,
        isFullTimeEmployee: Boolean(currentCommissionAttendantRecord?.isFullTimeEmployee),
        rows: commissionRows,
        totals: commissionTotals,
      });
      downloadBlobFile(fileName, blob, 'application/pdf');

      const uploadUrl = await generateEventFileUploadUrl({});
      const uploadResult = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
        },
        body: blob,
      });
      if (!uploadResult.ok) {
        throw new Error('Failed to upload the saved commission PDF.');
      }
      const { storageId } = await uploadResult.json();
      await saveCommissionSnapshotMutation({
        month: commissionDialog.month,
        year: selectedWorkspaceYear,
        period: commissionDialog.period,
        attendant: commissionDialog.attendant,
        storageId,
        fileName,
      });
    } catch (error) {
      console.error('Failed to export commission PDF', error);
      openNotice('The commission PDF could not be created. Please try again.');
    }
  };

  const exportCommissionSummaryReport = async () => {
    if (!commissionSummaryRows.length) {
      openNotice('There are no commission totals for this selection.');
      return;
    }
    try {
      const { blob, fileName } = await exportCommissionSummaryPdf({
        month: commissionDialog.month,
        year: selectedWorkspaceYear,
        period: commissionDialog.period,
        rows: commissionSummaryRows.map((row) => ({
          attendant: attendantDisplayNameMap[row.attendant] || row.attendant,
          total: row.total,
        })),
      });
      downloadBlobFile(fileName, blob, 'application/pdf');
      const uploadUrl = await generateEventFileUploadUrl({});
      const uploadResult = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/pdf',
        },
        body: blob,
      });
      if (!uploadResult.ok) {
        throw new Error('Failed to upload the saved summary PDF.');
      }
      const { storageId } = await uploadResult.json();
      await saveCommissionSummarySnapshotMutation({
        month: commissionDialog.month,
        year: selectedWorkspaceYear,
        period: commissionDialog.period,
        storageId,
        fileName,
      });
    } catch (error) {
      console.error('Failed to export commission summary PDF', error);
      openNotice('The commission summary PDF could not be created.');
    }
  };

  const handleProfileImageChange = (changeEvent, setter) => {
    const file = changeEvent.target.files?.[0];
    if (!file) {
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      window.alert('Profile images must be 8 MB or smaller.');
      changeEvent.target.value = '';
      return;
    }

    // Avatars render at ~40px; storing full-size base64 blobs bloated every query
    // that touches users (board avatars, file uploader names). Resize to a 128px
    // JPEG (~3-5KB) before storing.
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        const target = 128;
        const canvas = document.createElement('canvas');
        canvas.width = target;
        canvas.height = target;
        const ctx2d = canvas.getContext('2d');
        ctx2d.imageSmoothingQuality = 'high';
        // centre-crop to square, then scale down
        const sx = (image.naturalWidth - side) / 2;
        const sy = (image.naturalHeight - side) / 2;
        ctx2d.drawImage(image, sx, sy, side, side, 0, 0, target, target);
        const resized = canvas.toDataURL('image/jpeg', 0.82);
        setter((current) => ({ ...current, profilePic: resized }));
      } catch {
        window.alert('Could not process that image — try a JPG or PNG.');
      } finally {
        URL.revokeObjectURL(objectUrl);
        changeEvent.target.value = '';
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      window.alert('Could not read that image — try a JPG or PNG.');
      changeEvent.target.value = '';
    };
    image.src = objectUrl;
  };

  const saveProfile = async () => {
    if (!currentUser) {
      return;
    }

    const nextFirstName = profileForm.firstName.trim() || currentUser.firstName;
    const nextSurname = profileForm.surname.trim() || currentUser.surname;
    const nextDesignation = profileForm.designation.trim() || currentUser.designation;

    if (clerkUser) {
      await clerkUser.update({
        firstName: nextFirstName,
        lastName: nextSurname,
        unsafeMetadata: {
          ...(clerkUser.unsafeMetadata || {}),
          designation: nextDesignation,
        },
      });
    }

    await updateMyProfile({
      firstName: nextFirstName,
      surname: nextSurname,
      designation: nextDesignation,
      profilePic: profileForm.profilePic || '',
      theme: profileForm.theme === 'dark' ? 'dark' : 'light',
    });
    setShowProfileModal(false);
  };

  const openUserEditor = (userId) => {
    setEditingUserId(userId);
  };

  const toggleManagedUserBranch = (branchKey) => {
    setManagedUserForm((current) => ({
      ...current,
      assignedBranches: (current.assignedBranches || []).includes(branchKey)
        ? (current.assignedBranches || []).filter((item) => item !== branchKey)
        : [...(current.assignedBranches || []), branchKey],
    }));
  };

  const saveManagedUser = async () => {
    if (!editingUser) {
      return;
    }

    await updateManagedUserMutation({
      userId: editingUser.id,
      firstName: managedUserForm.firstName.trim() || editingUser.firstName,
      surname: managedUserForm.surname.trim() || editingUser.surname,
      designation: managedUserForm.designation.trim() || editingUser.designation,
      email: managedUserForm.email.trim() || editingUser.email,
      role: managedUserForm.role,
      profilePic: managedUserForm.profilePic || '',
      isApproved: Boolean(managedUserForm.isApproved),
      assignedBranches: [...new Set((managedUserForm.assignedBranches || []).filter(Boolean))],
    });
    setEditingUserId('');
  };

  const deleteManagedUser = async () => {
    if (!editingUser) {
      return;
    }

    const shouldDelete = await requestConfirmation({ title: 'Delete user', message: `Delete ${editingUser.firstName} ${editingUser.surname}?`, confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete) {
      return;
    }

    await removeManagedUserAction({ userId: editingUser.id });
    setEditingUserId('');
    setShowUsersModal(false);
  };

  const toggleMonth = (month) => setCollapsedMonths((current) => ({ ...current, [month]: !current[month] }));
  const saveMonthOrder = async (nextOrder) => {
    pendingMonthOrderRef.current = nextOrder;
    setMonthOrder(nextOrder);
    try {
      writeUserScopedStorage({
        currentUser,
        getKey: getMonthOrderStorageKey,
        value: nextOrder,
      });
      await updateMonthOrderMutation({ monthOrder: nextOrder });
    } catch (error) {
      console.error('Failed to save month order', error);
      pendingMonthOrderRef.current = null;
      if (currentUser && typeof window !== 'undefined') {
        const parsed = readUserScopedStorage({
          currentUser,
          getKey: getMonthOrderStorageKey,
          fallbackValue: null,
        });
        setMonthOrder(Array.isArray(parsed) && parsed.length === monthNames.length ? parsed : (currentUser?.monthOrder?.length === monthNames.length ? currentUser.monthOrder : monthNames));
      } else {
        setMonthOrder(currentUser?.monthOrder?.length === monthNames.length ? currentUser.monthOrder : monthNames);
      }
      window.alert('The month order could not be saved. Please try again.');
    }
  };
  const startMonthDrag = (month) => {
    setDraggedMonth(month);
    setDragOverMonth('');
  };
  const handleMonthDragOver = (event, month) => {
    event.preventDefault();
    if (!draggedMonth || draggedMonth === month) {
      return;
    }
    setDragOverMonth(month);
  };
  const handleMonthDrop = async (targetMonth) => {
    if (!draggedMonth || draggedMonth === targetMonth) {
      setDraggedMonth('');
      setDragOverMonth('');
      return;
    }
    const currentIndex = monthOrder.indexOf(draggedMonth);
    const targetIndex = monthOrder.indexOf(targetMonth);
    if (currentIndex === -1 || targetIndex === -1) {
      setDraggedMonth('');
      setDragOverMonth('');
      return;
    }
    const nextOrder = [...monthOrder];
    const [movedMonth] = nextOrder.splice(currentIndex, 1);
    nextOrder.splice(targetIndex, 0, movedMonth);
    setDraggedMonth('');
    setDragOverMonth('');
    await saveMonthOrder(nextOrder);
  };
  const endMonthDrag = () => {
    setDraggedMonth('');
    setDragOverMonth('');
  };
  const saveColumnOrderAfterPayment = async (nextOrder, fallbackOrder) => {
    setColumnOrderAfterPaymentDraft(nextOrder);
    try {
      await updateColumnOrderAfterPaymentMutation({ columnOrderAfterPayment: nextOrder });
    } catch (error) {
      console.error('Failed to save column order', error);
      setColumnOrderAfterPaymentDraft(fallbackOrder || currentUser?.columnOrderAfterPayment || []);
      window.alert('The column order could not be saved. Please try again.');
    }
  };

  const startColumnDrag = (columnKey) => {
    setDraggedColumnKey(columnKey);
    setDragOverColumnKey(columnKey);
  };

  const handleColumnDragOver = (event, columnKey) => {
    event.preventDefault();
    if (!draggedColumnKey || draggedColumnKey === columnKey) {
      return;
    }
    setDragOverColumnKey(columnKey);
  };

  const handleColumnDrop = async (targetColumnKey) => {
    if (!draggedColumnKey || draggedColumnKey === targetColumnKey) {
      setDraggedColumnKey('');
      setDragOverColumnKey('');
      return;
    }

  const paymentIndex = allColumns.findIndex((column) => column.key === 'accounts');
  const movable = paymentIndex === -1 ? [] : allColumns.slice(paymentIndex + 1).map((column) => column.key);
    const sourceIndex = movable.indexOf(draggedColumnKey);
    const targetIndex = movable.indexOf(targetColumnKey);

    if (sourceIndex === -1 || targetIndex === -1) {
      setDraggedColumnKey('');
      setDragOverColumnKey('');
      return;
    }

    const nextOrder = [...movable];
    const [moved] = nextOrder.splice(sourceIndex, 1);
    nextOrder.splice(targetIndex, 0, moved);

    setDraggedColumnKey('');
    setDragOverColumnKey('');
    await saveColumnOrderAfterPayment(nextOrder, movable);
  };

  const endColumnDrag = () => {
    setDraggedColumnKey('');
    setDragOverColumnKey('');
  };
  const renameColumn = (columnKey) => {
    if (!canConfigureBoard) {
      return;
    }
    setAdminMenuColumn(null);
    const customColumn = customColumns.find((column) => column.key === columnKey);
    setRenameDialog({ isOpen: true, columnKey, value: customColumn?.label || columnLabels[columnKey] || '' });
  };

  const openRightsManager = (columnKey) => {
    setAdminMenuColumn(null);
    setRightsColumnKey(columnKey);
  };

  const deleteCustomColumn = async (columnKey) => {
    const column = customColumns.find((entry) => entry.key === columnKey);
    if (!column) {
      return;
    }
    setAdminMenuColumn(null);
    const shouldDelete = await requestConfirmation({ title: 'Delete column', message: 'Delete the whole column ' + column.label + '?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete) {
      return;
    }
    try {
      await removeCustomColumnMutation({ columnKey });
    } catch (error) {
      console.error('Failed to delete custom column', error);
      window.alert('The column could not be deleted. Please try again.');
    }
  };

  const handleAddCustomColumn = async (submitEvent) => {
    submitEvent?.preventDefault?.();
    if (!canConfigureBoard) {
      return;
    }
    const trimmedName = newColumnName.trim();
    if (!trimmedName) {
      window.alert('Please enter a column name.');
      return;
    }
    try {
      await createCustomColumnMutation({ label: trimmedName, type: newColumnType });
      setShowAddColumnModal(false);
      setNewColumnName('');
      setNewColumnType('text');
    } catch (error) {
      console.error('Failed to create custom column', error);
      window.alert(error?.message || 'The column could not be added.');
    }
  };

  const openCustomOptionManager = (columnKey) => {
    setAdminMenuColumn(null);
    setCustomOptionManagerKey(columnKey);
    setNewCustomOptionName('');
    setNewCustomOptionColor('#d6d6d6');
    const initialDrafts = Object.fromEntries((customItemOptionsByColumn[columnKey] || []).map((option) => [option.optionKey, { name: option.name, color: option.color }]));
    setCustomOptionDrafts((current) => ({ ...current, [columnKey]: initialDrafts }));
  };

  const updateCustomOptionDraft = (columnKey, optionKey, key, value) => {
    setCustomOptionDrafts((current) => {
      const currentOption = (customItemOptionsByColumn[columnKey] || []).find((option) => option.optionKey === optionKey);
      return {
        ...current,
        [columnKey]: {
          ...(current[columnKey] || {}),
          [optionKey]: {
            ...((current[columnKey] || {})[optionKey] || { name: currentOption?.name || optionKey, color: currentOption?.color || '#d6d6d6' }),
            [key]: key === 'name' ? value.slice(0, 40) : value,
          },
        },
      };
    });
  };

  const addCustomOption = async () => {
    const columnKey = customOptionManagerKey;
    const name = newCustomOptionName.trim();
    if (!columnKey || !name) {
      return;
    }
    const options = customItemOptionsByColumn[columnKey] || [];
    try {
      await upsertLabelOptionMutation({
        columnKey,
        optionKey: name,
        name,
        color: newCustomOptionColor,
        order: options.length,
      });
      setNewCustomOptionName('');
      setNewCustomOptionColor('#d6d6d6');
    } catch (error) {
      console.error('Failed to add custom option', error);
      window.alert(error?.message || 'The option could not be added.');
    }
  };

  const saveCustomOption = async (columnKey, optionKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = ((customOptionDrafts[columnKey] || {})[optionKey]) || {};
    const currentOption = (customItemOptionsByColumn[columnKey] || []).find((option) => option.optionKey === optionKey);
    const nextName = (draft.name ?? currentOption?.name ?? '').trim();
    const nextColor = draft.color || currentOption?.color || '#d6d6d6';
    if (!nextName) {
      window.alert('Please enter a name before saving.');
      return;
    }
    try {
      await upsertLabelOptionMutation({
        columnKey,
        optionKey,
        name: nextName,
        color: nextColor,
        order: currentOption?.order || 0,
      });
      if (currentOption && currentOption.name !== nextName) {
        const column = customColumns.find((entry) => entry.key === columnKey);
        replaceEvents((current) => current.map((event) => {
          const currentValue = (event.customFields || {})[columnKey];
          if (column?.type === 'multiItem') {
            const mapped = Array.isArray(currentValue) ? currentValue.map((item) => item === currentOption.name ? nextName : item) : [];
            return { ...event, customFields: { ...(event.customFields || {}), [columnKey]: Array.from(new Set(mapped)) } };
          }
          return { ...event, customFields: { ...(event.customFields || {}), [columnKey]: currentValue === currentOption.name ? nextName : currentValue || '' } };
        }));
      }
    } catch (error) {
      console.error('Failed to save custom option', error);
      window.alert(error?.message || 'The option could not be saved.');
    }
  };

  const deleteCustomOption = async (columnKey, optionKey) => {
    const option = (customItemOptionsByColumn[columnKey] || []).find((entry) => entry.optionKey === optionKey);
    const label = option?.name || optionKey;
    const shouldDelete = await requestConfirmation({ title: 'Delete option', message: 'Delete option ' + label + '?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption(columnKey, optionKey);
    const column = customColumns.find((entry) => entry.key === columnKey);
    replaceEvents((current) => current.map((event) => {
      const currentValue = (event.customFields || {})[columnKey];
      if (column?.type === 'multiItem') {
        return { ...event, customFields: { ...(event.customFields || {}), [columnKey]: Array.isArray(currentValue) ? currentValue.filter((item) => item !== label) : [] } };
      }
      return { ...event, customFields: { ...(event.customFields || {}), [columnKey]: currentValue === label ? '' : (currentValue || '') } };
    }));
  };

  const openCustomOptionSelector = (columnKey, eventId) => {
    setActiveRowId(eventId);
    setCustomOptionEditor({ columnKey, eventId });
  };

  const selectCustomSingleValue = (columnKey, eventId, value) => {
    updateEventCustomField(eventId, columnKey, value);
    setCustomOptionEditor({ columnKey: '', eventId: '' });
  };

  const toggleCustomMultiValue = (columnKey, eventId, value) => {
    updateEvent(eventId, (event) => {
      const currentValues = Array.isArray((event.customFields || {})[columnKey]) ? (event.customFields || {})[columnKey] : [];
      const hasValue = currentValues.includes(value);
      return {
        ...event,
        customFields: {
          ...(event.customFields || {}),
          [columnKey]: hasValue ? currentValues.filter((item) => item !== value) : [...currentValues, value],
        },
      };
    });
  };
  const getColumnPermission = (columnKey, subjectType, subjectValue) => (permissionsByColumn[columnKey] || []).find((permission) => subjectType === 'role' ? permission.subjectType === 'role' && permission.role === subjectValue : permission.subjectType === 'user' && permission.userId === subjectValue);

  const saveColumnPermission = async (columnKey, subjectType, subjectValue, patch) => {
    const existing = getColumnPermission(columnKey, subjectType, subjectValue);
    const next = {
      canView: existing?.canView ?? true,
      canEdit: existing?.canEdit ?? true,
      ...patch,
    };

    if (!next.canView) {
      next.canEdit = false;
    }
    if (patch.canEdit === true) {
      next.canView = true;
    }

    if (next.canView && next.canEdit) {
      if (existing) {
        await removeColumnPermissionMutation({ permissionId: existing.id });
      }
      return;
    }

    await upsertColumnPermissionMutation({
      columnKey,
      subjectType,
      role: subjectType === 'role' ? subjectValue : undefined,
      userId: subjectType === 'user' ? subjectValue : undefined,
      canView: next.canView,
      canEdit: next.canEdit,
    });
  };

  const clearColumnPermission = async (columnKey, subjectType, subjectValue) => {
    const existing = getColumnPermission(columnKey, subjectType, subjectValue);
    if (!existing) {
      return;
    }
    await removeColumnPermissionMutation({ permissionId: existing.id });
  };

  const toggleSelection = (setter, value) => {
    setter((current) => (current.includes(value) ? current.filter((item) => item !== value) : [...current, value]));
  };

  const toggleGroupFilter = (groupId) => {
    setFiltersOpen(false);
    setNewOnlyMode(false);
    setGroupFilterId((current) => (current === groupId ? '' : groupId));
  };

  const clearFilters = ({ includeSearch = false } = {}) => {
    setGroupFilterId('');
    setSelectedBranches([]);
    setSelectedProducts([]);
    setSelectedStatuses([]);
    setSelectedPayments([]);
    setSelectedAttendants([]);
    if (includeSearch) {
      setSearch('');
    }
  };
  const activeFilterCount =
    (groupFilterId ? 1 : 0) +
    selectedBranches.length +
    selectedProducts.length +
    selectedStatuses.length +
    selectedPayments.length +
    selectedAttendants.length;
  const hasActiveFilters = activeFilterCount > 0;
  const activeSavedFilterViewId = useMemo(() => {
    const sameValues = (left = [], right = []) =>
      left.length === right.length && left.every((value, index) => value === right[index]);
    const match = savedFilterViews.find(
      (view) =>
        sameValues(view.branches || [], selectedBranches) &&
        sameValues(view.products || [], selectedProducts) &&
        sameValues(view.statuses || [], selectedStatuses) &&
        sameValues(view.payments || [], selectedPayments) &&
        sameValues(view.attendants || [], selectedAttendants)
      );
      return match?.id || '';
  }, [savedFilterViews, selectedAttendants, selectedBranches, selectedProducts, selectedStatuses, selectedPayments]);

  const openSaveCustomViewModal = () => {
    if (savedFilterViews.length >= 8) {
      openNotice('You can save up to 8 custom views.');
      return;
    }
    setNewFilterViewName('');
    setSaveFilterViewModalOpen(true);
  };

  const saveCustomFilterView = () => {
    const name = newFilterViewName.trim();
    if (!name) {
      openNotice('Please enter a custom view name.');
      return;
    }
    if (savedFilterViews.some((view) => view.name.toLowerCase() === name.toLowerCase())) {
      openNotice('That custom view name already exists.');
      return;
    }
    setSavedFilterViews((current) => [...current, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.slice(0, 15),
      branches: [...selectedBranches],
      products: [...selectedProducts],
      statuses: [...selectedStatuses],
      payments: [...selectedPayments],
      attendants: [...selectedAttendants],
    }].slice(0, 8));
    setSaveFilterViewModalOpen(false);
    setNewFilterViewName('');
  };

  const applySavedFilterView = (view) => {
    setSelectedBranches([...(view.branches || [])]);
    setSelectedProducts([...(view.products || [])]);
    setSelectedStatuses([...(view.statuses || [])]);
    setSelectedPayments([...(view.payments || [])]);
    setSelectedAttendants([...(view.attendants || [])]);
  };

  const deleteSavedFilterView = (viewId) => {
    setSavedFilterViews((current) => current.filter((view) => view.id !== viewId));
  };

  const requestDeleteSavedFilterView = async (view) => {
    const confirmed = await requestConfirmation({
      title: 'Delete custom view',
      message: `Delete "${view.name}" permanently?`,
      confirmLabel: 'Delete',
      tone: 'danger'
    });
    if (confirmed) {
      deleteSavedFilterView(view.id);
    }
  };


  const openBranchManager = () => {
    setAdminMenuColumn(null);
    setBranchDrafts(Object.fromEntries(branchOptions.map((option) => [option.abbreviation, {
      abbreviation: option.abbreviation,
      fullName: option.fullName,
      color: option.color,
      email: option.email || '',
      address: option.address || '',
      addressPlaceId: option.addressPlaceId || '',
      addressLat: typeof option.addressLat === 'number' ? option.addressLat : null,
      addressLng: typeof option.addressLng === 'number' ? option.addressLng : null,
    }])));
    setBranchManagerOpen(true);
  };

  const addBranchOption = () => {
    const fullName = newBranchFullName.trim();
    const abbreviation = newBranchAbbreviation.trim().toUpperCase();
    const email = newBranchEmail.trim().toLowerCase();
    const address = newBranchAddress.trim();
    if (!fullName || !abbreviation || abbreviation.length > 7) {
      return;
    }
    if (!isValidCoZaEmail(email)) {
      openNotice('Please enter a valid .co.za email address.');
      return;
    }
    if (branchOptions.some((option) => option.abbreviation.toLowerCase() === abbreviation.toLowerCase())) {
      openNotice('That abbreviation already exists.');
      return;
    }
    if (branchOptions.some((option) => option.fullName.toLowerCase() === fullName.toLowerCase())) {
      openNotice('That branch name already exists.');
      return;
    }
    const newOption = {
      abbreviation,
      fullName,
      color: newBranchColor,
      email,
      address,
      addressPlaceId: newBranchAddressPlaceId,
      addressLat: newBranchAddressLat,
      addressLng: newBranchAddressLng,
    };
    persistLabelOption('branch', abbreviation, fullName, abbreviation, newBranchColor, branchOptions.length, '', email, address, newBranchAddressPlaceId, newBranchAddressLat, newBranchAddressLng);
    setBranchOptions((current) => [...current, newOption]);
    setBranchDrafts((current) => ({ ...current, [abbreviation]: newOption }));
    setNewBranchFullName('');
    setNewBranchAbbreviation('');
    setNewBranchColor('#b8d9ff');
    setNewBranchEmail('');
    setNewBranchAddress('');
    setNewBranchAddressPlaceId('');
    setNewBranchAddressLat(null);
    setNewBranchAddressLng(null);
  };

  const updateBranchDraft = (branchKey, key, value) => {
    setBranchDrafts((current) => ({
      ...current,
      [branchKey]: {
        ...(current[branchKey] || {
          abbreviation: branchKey,
          fullName: branchKey,
          color: '#b8d9ff',
          email: '',
          address: '',
          addressPlaceId: '',
          addressLat: null,
          addressLng: null,
        }),
        [key]: key === 'abbreviation' ? value.toUpperCase().slice(0, 7) : value,
      },
    }));
  };

  const saveBranchOption = (branchKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = branchDrafts[branchKey];
    const nextFullName = draft?.fullName?.trim();
    const nextAbbreviation = draft?.abbreviation?.trim().toUpperCase();
    const nextColor = draft?.color || '#b8d9ff';
    const nextEmail = String(draft?.email || '').trim().toLowerCase();
    const nextAddress = String(draft?.address || '').trim();
    const nextAddressPlaceId = String(draft?.addressPlaceId || '').trim();
    const nextAddressLat = typeof draft?.addressLat === 'number' ? draft.addressLat : null;
    const nextAddressLng = typeof draft?.addressLng === 'number' ? draft.addressLng : null;
    if (!nextFullName || !nextAbbreviation || nextAbbreviation.length > 7) {
      openNotice('Please enter a full name and an abbreviation of 7 characters or less.');
      return;
    }
    if (!isValidCoZaEmail(nextEmail)) {
      openNotice('Please enter a valid .co.za email address.');
      return;
    }
    const duplicateAbbreviation = branchOptions.some((option) => option.abbreviation !== branchKey && option.abbreviation.toLowerCase() === nextAbbreviation.toLowerCase());
    if (duplicateAbbreviation) {
      openNotice('That abbreviation already exists.');
      return;
    }
    const duplicateBranchName = branchOptions.some((option) => option.abbreviation !== branchKey && option.fullName.toLowerCase() === nextFullName.toLowerCase());
    if (duplicateBranchName) {
      openNotice('That branch name already exists.');
      return;
    }

    persistLabelOption('branch', nextAbbreviation, nextFullName, nextAbbreviation, nextColor, branchOptions.findIndex((option) => option.abbreviation === branchKey), '', nextEmail, nextAddress, nextAddressPlaceId, nextAddressLat, nextAddressLng);
      if (nextAbbreviation !== branchKey) {
        removeLabelOption('branch', branchKey);
      }
      setBranchOptions((current) => current.map((option) => (option.abbreviation === branchKey ? {
        abbreviation: nextAbbreviation,
        fullName: nextFullName,
        color: nextColor,
        email: nextEmail,
        address: nextAddress,
        addressPlaceId: nextAddressPlaceId,
        addressLat: nextAddressLat,
        addressLng: nextAddressLng,
      } : option)));
    if (nextAbbreviation !== branchKey) {
      replaceEvents((current) => current.map((event) => ({
        ...event,
        branch: Array.from(new Set(event.branch.map((item) => (item === branchKey ? nextAbbreviation : item)))),
      })));
      setSelectedBranches((current) => current.map((item) => (item === branchKey ? nextAbbreviation : item)));
      setEventForm((current) => ({
        ...current,
        branch: current.branch.map((item) => (item === branchKey ? nextAbbreviation : item)),
      }));
      setBranchDrafts((current) => {
        const nextDrafts = { ...current };
        delete nextDrafts[branchKey];
        nextDrafts[nextAbbreviation] = {
          abbreviation: nextAbbreviation,
          fullName: nextFullName,
          color: nextColor,
          email: nextEmail,
          address: nextAddress,
          addressPlaceId: nextAddressPlaceId,
          addressLat: nextAddressLat,
          addressLng: nextAddressLng,
        };
        return nextDrafts;
      });
      return;
    }
    setBranchDrafts((current) => ({
      ...current,
      [branchKey]: {
        abbreviation: nextAbbreviation,
        fullName: nextFullName,
        color: nextColor,
        email: nextEmail,
        address: nextAddress,
        addressPlaceId: nextAddressPlaceId,
        addressLat: nextAddressLat,
        addressLng: nextAddressLng,
      },
    }));
  };

  const deleteBranchOption = async (branchKey) => {
    const label = branchFullNames[branchKey] || branchKey;
    const shouldDelete = await requestConfirmation({ title: 'Delete branch', message: `Delete branch ${label}?`, confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption('branch', branchKey);
      setBranchOptions((current) => current.filter((option) => option.abbreviation !== branchKey));
    setBranchDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[branchKey];
      return nextDrafts;
    });
    replaceEvents((current) => current.map((event) => ({
      ...event,
      branch: event.branch.filter((item) => item !== branchKey),
    })));
    setSelectedBranches((current) => current.filter((item) => item !== branchKey));
    setEventForm((current) => ({
      ...current,
      branch: current.branch.filter((item) => item !== branchKey),
    }));
  };

  const openBranchSelector = (eventId) => {
    setActiveRowId(eventId);
    setBranchEditorEventId(eventId);
  };

  const toggleBranchOnEvent = (eventId, branchName) => {
    updateEvent(eventId, (event) => {
      const hasBranch = event.branch.includes(branchName);
      return {
        ...event,
        branch: hasBranch ? event.branch.filter((item) => item !== branchName) : [...event.branch, branchName],
      };
    });
  };

  const openProductManager = () => {
    setAdminMenuColumn(null);
    setProductDrafts(Object.fromEntries(productOptions.map((option) => {
      const productKey = getProductIdentity(option);
      return [productKey, { abbreviation: getProductStoredValue(option), fullName: sanitizeProductLabel(option.fullName), color: option.color }];
    })));
    setProductManagerOpen(true);
  };

  const addProductOption = () => {
    const fullName = newProductFullName.trim();
    const abbreviation = newProductAbbreviation.trim().toUpperCase();
    if (!fullName || !abbreviation || abbreviation.length > 7) {
      return;
    }
    if (productOptions.some((option) => option.abbreviation === abbreviation)) {
      openNotice('A product with that abbreviation already exists. Please change it slightly.');
      return;
    }
    if (productOptions.some((option) => option.fullName.toLowerCase() === fullName.toLowerCase())) {
      openNotice('That product name already exists.');
      return;
    }
    const newOption = { abbreviation, fullName, color: newProductColor };
    persistLabelOption('products', abbreviation, fullName, abbreviation, newProductColor, productOptions.length);
    setProductOptions((current) => [...current, newOption]);
    setProductDrafts((current) => ({ ...current, [abbreviation]: newOption }));
    setNewProductFullName('');
    setNewProductAbbreviation('');
    setNewProductColor('#d9edf8');
  };

  const updateProductDraft = (productKey, key, value) => {
    setProductDrafts((current) => ({
      ...current,
      [productKey]: {
        ...(current[productKey] || { abbreviation: '', fullName: '', color: '#d9edf8' }),
        [key]: key === 'abbreviation' ? value.toUpperCase().slice(0, 7) : value,
      },
    }));
  };

  const saveProductOption = (productKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = productDrafts[productKey];
    const nextFullName = draft?.fullName?.trim();
    const nextColor = draft?.color || '#d9edf8';
    const nextAbbreviation = draft?.abbreviation?.trim().toUpperCase();
    const existingOption = productOptions.find((option) => (option.optionKey || option.abbreviation) === productKey);
    const draftKeyAfterSave = existingOption?.optionKey || nextAbbreviation;
    const previousStoredValue = existingOption?.abbreviation || productKey;
    if (!nextFullName || !nextAbbreviation || nextAbbreviation.length > 7) {
      openNotice('Please enter a full name and an abbreviation of 7 characters or less.');
      return;
    }
    const duplicateAbbreviation = productOptions.some((option) => (option.optionKey || option.abbreviation) !== productKey && option.abbreviation === nextAbbreviation);
    if (duplicateAbbreviation) {
      openNotice('Another product already uses that abbreviation.');
      return;
    }
    const duplicateProductName = productOptions.some((option) => (option.optionKey || option.abbreviation) !== productKey && option.fullName.toLowerCase() === nextFullName.toLowerCase());
    if (duplicateProductName) {
      openNotice('That product name already exists.');
      return;
    }
    persistLabelOption('products', productKey, nextFullName, nextAbbreviation, nextColor, productOptions.findIndex((option) => (option.optionKey || option.abbreviation) === productKey));
      setProductOptions((current) => current.map((option) => ((option.optionKey || option.abbreviation) === productKey ? { ...option, abbreviation: nextAbbreviation, fullName: nextFullName, color: nextColor } : option)));
    if (nextAbbreviation !== previousStoredValue) {
      replaceEvents((current) => current.map((event) => ({
        ...event,
        products: Array.from(new Set(event.products.map((item) => (item === previousStoredValue ? nextAbbreviation : item)))),
      })));
      setSelectedProducts((current) => current.map((item) => (item === previousStoredValue ? nextAbbreviation : item)));
      setEventForm((current) => ({
        ...current,
        products: current.products.map((item) => (item === previousStoredValue ? nextAbbreviation : item)),
      }));
    }
    setProductDrafts((current) => {
      const nextDrafts = { ...current };
      if (draftKeyAfterSave !== productKey) {
        delete nextDrafts[productKey];
      }
      nextDrafts[draftKeyAfterSave] = { abbreviation: nextAbbreviation, fullName: nextFullName, color: nextColor };
      return nextDrafts;
    });
  };

  const deleteProductOption = async (productKey) => {
    const label = productFullNames[productKey] || productKey;
    const shouldDelete = await requestConfirmation({ title: 'Delete product', message: `Delete product ${label}?`, confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption('products', productKey);
      setProductOptions((current) => current.filter((option) => getProductIdentity(option) !== productKey));
    setProductDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[productKey];
      return nextDrafts;
    });
    replaceEvents((current) => current.map((event) => ({
      ...event,
      products: event.products.filter((item) => item !== productKey),
    })));
    setSelectedProducts((current) => current.filter((item) => item !== productKey));
    setEventForm((current) => ({
      ...current,
      products: current.products.filter((item) => item !== productKey),
    }));
  };

  const openProductSelector = (eventId) => {
    setActiveRowId(eventId);
    setProductEditorEventId(eventId);
  };

  const toggleProductOnEvent = (eventId, productKey) => {
    updateEvent(eventId, (event) => {
      const hasProduct = event.products.includes(productKey);
      if (hasProduct) {
        const nextQuantities = { ...(event.productQuantities || {}) };
        delete nextQuantities[productKey];
        return {
          ...event,
          products: event.products.filter((item) => item !== productKey),
          productQuantities: nextQuantities,
        };
      }
      return {
        ...event,
        products: [...event.products, productKey],
      };
    });
  };

  const setProductQuantity = (eventId, productKey, nextQty) => {
    const clamped = Math.max(1, Math.min(9, Math.round(nextQty) || 1));
    updateEvent(eventId, (event) => ({
      ...event,
      productQuantities: { ...(event.productQuantities || {}), [productKey]: clamped },
    }));
  };

  const openStatusManager = () => {
    setAdminMenuColumn(null);
    setStatusDrafts(Object.fromEntries(statusOptions.map((option) => [option.name, { name: option.name, color: option.color }])));
    setStatusManagerOpen(true);
  };

  const addStatusOption = () => {
    const name = newStatusName.trim();
    if (!name || name.length > 15) {
      return;
    }
    if (statusOptions.some((option) => option.name.toLowerCase() === name.toLowerCase())) {
      window.alert('That status already exists.');
      return;
    }
    const newOption = { name, color: newStatusColor };
    persistLabelOption('status', name, name, '', newStatusColor, statusOptions.length);
    setStatusOptions((current) => [...current, newOption]);
    setStatusDrafts((current) => ({ ...current, [name]: newOption }));
    setNewStatusName('');
    setNewStatusColor('#23b26d');
  };

  const updateStatusDraft = (statusKey, key, value) => {
    setStatusDrafts((current) => ({
      ...current,
      [statusKey]: {
        ...(current[statusKey] || { name: statusKey, color: '#23b26d' }),
        [key]: key === 'name' ? value.slice(0, 15) : value,
      },
    }));
  };

  const saveStatusOption = (statusKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = statusDrafts[statusKey];
    const nextName = draft?.name?.trim();
    const nextColor = draft?.color || '#23b26d';
    if (!nextName || nextName.length > 15) {
      window.alert('Please enter a status name of 15 characters or less.');
      return;
    }
    const duplicateName = statusOptions.some((option) => option.name !== statusKey && option.name.toLowerCase() === nextName.toLowerCase());
    if (duplicateName) {
      window.alert('That status already exists.');
      return;
    }
    if (nextName !== statusKey && CONFIRMED_STATUSES.includes(statusKey)) {
      openNotice(`"${statusKey}" can't be renamed: reports, delete protection and the status alerts depend on it. You can still change its colour.`);
      return;
    }
    persistLabelOption('status', nextName, nextName, '', nextColor, statusOptions.findIndex((option) => option.name === statusKey));
      if (nextName !== statusKey) {
        removeLabelOption('status', statusKey);
      }
      setStatusOptions((current) => current.map((option) => (option.name === statusKey ? { name: nextName, color: nextColor } : option)));
    if (nextName !== statusKey) {
      replaceEvents((current) => current.map((event) => ({ ...event, status: event.status === statusKey ? nextName : event.status })));
      setSelectedStatuses((current) => current.map((item) => (item === statusKey ? nextName : item)));
      setEventForm((current) => ({ ...current, status: current.status === statusKey ? nextName : current.status }));
      setStatusDrafts((current) => {
        const nextDrafts = { ...current };
        delete nextDrafts[statusKey];
        nextDrafts[nextName] = { name: nextName, color: nextColor };
        return nextDrafts;
      });
      return;
    }
    setStatusDrafts((current) => ({ ...current, [statusKey]: { name: nextName, color: nextColor } }));
  };

  const deleteStatusOption = async (statusKey) => {
    if (CONFIRMED_STATUSES.includes(statusKey)) {
      openNotice(`"${statusKey}" can't be deleted: reports, delete protection and the status alerts depend on it.`);
      return;
    }
    const shouldDelete = await requestConfirmation({ title: 'Delete status', message: 'Delete status ' + statusKey + '?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption('status', statusKey);
      setStatusOptions((current) => current.filter((option) => option.name !== statusKey));
    setStatusDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[statusKey];
      return nextDrafts;
    });
    replaceEvents((current) => current.map((event) => ({ ...event, status: event.status === statusKey ? '' : event.status })));
    setSelectedStatuses((current) => current.filter((item) => item !== statusKey));
    setEventForm((current) => ({ ...current, status: current.status === statusKey ? '' : current.status }));
  };

  const openStatusSelector = (eventId) => {
    setActiveRowId(eventId);
    setStatusEditorEventId(eventId);
  };

  const selectStatusOnEvent = async (eventId, statusName) => {
    const target = eventsRef.current.find((event) => event.id === eventId);
    setStatusEditorEventId(null);
    if (target && isStatusRevert(target.status, statusName)) {
      const confirmed = await requestConfirmation({
        title: 'Move a confirmed booking back?',
        message: `${target.name || 'This booking'} is ${target.status}. Change it to ${statusName || 'no status'}? An admin will be notified of this change.`,
        confirmLabel: `Change to ${statusName || 'no status'}`,
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    if (target && target.bookingGroupId && target.status !== statusName && (groupSizes.get(target.bookingGroupId) || 0) > 1) {
      setGroupStatusPrompt({ eventId, statusName, count: groupSizes.get(target.bookingGroupId) || 0 });
      return;
    }
    updateEvent(eventId, (event) => ({ ...event, status: statusName }));
  };

  const applyGroupStatusChoice = (applyToAll) => {
    const prompt = groupStatusPrompt;
    setGroupStatusPrompt(null);
    if (!prompt) return;
    if (applyToAll) pendingGroupStatusRef.current.add(prompt.eventId);
    updateEvent(prompt.eventId, (event) => ({ ...event, status: prompt.statusName }));
  };

  const unlinkSelectedFromGroup = async (eventId) => {
    if (!window.confirm('Unlink this row from its linked booking? It keeps its data but will no longer share changes, files or updates with the other rows.')) return;
    try {
      await unlinkFromGroupMutation({ eventKey: eventId });
    } catch (error) {
      console.error('Failed to unlink', error);
      openNotice('The row could not be unlinked right now.');
    }
  };

  const openManagedSingleManager = (columnKey) => {
    setAdminMenuColumn(null);
    const options = managedSingleOptions[columnKey] || [];
    setManagedSingleDrafts((current) => ({
      ...current,
      [columnKey]: Object.fromEntries(options.map((option) => [option.name, { name: option.name, color: option.color }])),
    }));
    setNewManagedOptionName('');
    setNewManagedOptionColor(['paymentStatus', 'accounts'].includes(columnKey) ? '#2b61d1' : '#d93c56');
    setManagedSingleManagerKey(columnKey);
  };

  const addManagedSingleOption = () => {
    const columnKey = managedSingleManagerKey;
    const name = newManagedOptionName.trim();
    if (!columnKey || !name || name.length > 15) {
      return;
    }
    const options = managedSingleOptions[columnKey] || [];
    if (options.some((option) => option.name.toLowerCase() === name.toLowerCase())) {
      window.alert('That option already exists.');
      return;
    }
    const newOption = { name, color: newManagedOptionColor };
    persistLabelOption(columnKey, name, name, '', newManagedOptionColor, options.length);
    setManagedSingleOptions((current) => ({ ...current, [columnKey]: [...(current[columnKey] || []), newOption] }));
    setManagedSingleDrafts((current) => ({ ...current, [columnKey]: { ...(current[columnKey] || {}), [name]: newOption } }));
    setNewManagedOptionName('');
  };

  const updateManagedSingleDraft = (columnKey, optionKey, key, value) => {
    setManagedSingleDrafts((current) => ({
      ...current,
      [columnKey]: {
        ...(current[columnKey] || {}),
        [optionKey]: {
          ...((current[columnKey] || {})[optionKey] || { name: optionKey, color: '#d6d6d6' }),
          [key]: key === 'name' ? value.slice(0, 15) : value,
        },
      },
    }));
  };

  const saveManagedSingleOption = (columnKey, optionKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = (managedSingleDrafts[columnKey] || {})[optionKey];
    const nextName = draft?.name?.trim();
    const nextColor = draft?.color || '#d6d6d6';
    if (!nextName || nextName.length > 15) {
      window.alert('Please enter a name of 15 characters or less.');
      return;
    }
    const options = managedSingleOptions[columnKey] || [];
    if (options.some((option) => option.name !== optionKey && option.name.toLowerCase() === nextName.toLowerCase())) {
      window.alert('That option already exists.');
      return;
    }
    persistLabelOption(columnKey, nextName, nextName, '', nextColor, options.findIndex((option) => option.name === optionKey));
      if (nextName !== optionKey) {
        removeLabelOption(columnKey, optionKey);
      }
      setManagedSingleOptions((current) => ({ ...current, [columnKey]: (current[columnKey] || []).map((option) => (option.name === optionKey ? { name: nextName, color: nextColor } : option)) }));
    if (nextName !== optionKey) {
      replaceEvents((current) => current.map((event) => ({ ...event, [columnKey]: event[columnKey] === optionKey ? nextName : event[columnKey] })));
      if (columnKey === 'paymentStatus') {
        setSelectedPayments((current) => current.map((item) => (item === optionKey ? nextName : item)));
      }
      setEventForm((current) => ({ ...current, [columnKey]: current[columnKey] === optionKey ? nextName : current[columnKey] }));
      setManagedSingleDrafts((current) => {
        const nextDrafts = { ...(current[columnKey] || {}) };
        delete nextDrafts[optionKey];
        nextDrafts[nextName] = { name: nextName, color: nextColor };
        return { ...current, [columnKey]: nextDrafts };
      });
      return;
    }
    setManagedSingleDrafts((current) => ({ ...current, [columnKey]: { ...(current[columnKey] || {}), [optionKey]: { name: nextName, color: nextColor } } }));
  };

  const deleteManagedSingleOption = async (columnKey, optionKey) => {
    const shouldDelete = await requestConfirmation({ title: 'Delete option', message: 'Delete option ' + optionKey + '?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption(columnKey, optionKey);
      setManagedSingleOptions((current) => ({ ...current, [columnKey]: (current[columnKey] || []).filter((option) => option.name !== optionKey) }));
    setManagedSingleDrafts((current) => {
      const nextColumnDrafts = { ...(current[columnKey] || {}) };
      delete nextColumnDrafts[optionKey];
      return { ...current, [columnKey]: nextColumnDrafts };
    });
    replaceEvents((current) => current.map((event) => ({ ...event, [columnKey]: event[columnKey] === optionKey ? '' : event[columnKey] })));
    if (columnKey === 'paymentStatus') {
      setSelectedPayments((current) => current.filter((item) => item !== optionKey));
    }
    setEventForm((current) => ({ ...current, [columnKey]: current[columnKey] === optionKey ? '' : current[columnKey] }));
  };

  const openManagedSingleSelector = (columnKey, eventId) => {
    setActiveRowId(eventId);
    setManagedSingleEditor({ columnKey, eventId });
  };

  const selectManagedSingleValue = (columnKey, eventId, value) => {
    setManagedSingleEditor({ columnKey: '', eventId: '' });
    if (columnKey === 'snappic') {
      const target = eventsRef.current.find((event) => event.id === eventId);
      const count = target && target.bookingGroupId ? groupSizes.get(target.bookingGroupId) || 0 : 0;
      if (target && count > 1 && (target.snappic || '') !== value) {
        setGroupSnappicPrompt({ eventId, value, count });
        return;
      }
    }
    updateEvent(eventId, (event) => ({ ...event, [columnKey]: value }));
  };

  const applyGroupSnappicChoice = (applyToAll) => {
    const prompt = groupSnappicPrompt;
    setGroupSnappicPrompt(null);
    if (!prompt) return;
    if (applyToAll) pendingGroupSnappicRef.current.add(prompt.eventId);
    updateEvent(prompt.eventId, (event) => ({ ...event, snappic: prompt.value }));
  };

  const openAttendantManager = () => {
    setAdminMenuColumn(null);
    setNewAttendantBranch('');
    setAttendantDrafts(Object.fromEntries(attendantOptions.map((option) => [option.fullName, {
      fullName: option.fullName,
      displayName: option.displayName || option.fullName,
      firstName: option.firstName || '',
      lastName: option.lastName || '',
      cellNumber: option.cellNumber || '',
      branchKey: option.branchKey || '',
      address: option.address || '',
      addressPlaceId: option.addressPlaceId || '',
      addressLat: typeof option.addressLat === 'number' ? option.addressLat : null,
      addressLng: typeof option.addressLng === 'number' ? option.addressLng : null,
      vehicleMake: option.vehicleMake || '',
      vehicleColor: option.vehicleColor || '',
      vehicleNumberPlate: option.vehicleNumberPlate || '',
      isFullTimeEmployee: Boolean(option.isFullTimeEmployee),
    }])));
    setAttendantManagerOpen(true);
  };

  const addAttendantOption = () => {
    const fullName = newAttendantName.trim();
    if (!fullName || fullName.length > 100) {
      return;
    }
    if (attendantOptions.some((option) => option.fullName.toLowerCase() === fullName.toLowerCase())) {
      window.alert('That attendant already exists.');
      return;
    }
    const branchStyle = branchStyles[newAttendantBranch];
    const newOption = {
      fullName,
      displayName: fullName,
      firstName: '',
      lastName: '',
      cellNumber: '',
      branchKey: newAttendantBranch || '',
      address: '',
      addressPlaceId: '',
      addressLat: null,
      addressLng: null,
      vehicleMake: '',
      vehicleColor: '',
      vehicleNumberPlate: '',
      isFullTimeEmployee: false,
    };
    void upsertLabelOptionMutation({
      columnKey: 'attendants',
      optionKey: fullName,
      name: fullName,
      displayName: fullName,
      firstName: '',
      lastName: '',
      cellNumber: '',
      abbreviation: '',
      branchKey: newAttendantBranch || '',
      vehicleMake: '',
      vehicleColor: '',
      vehicleNumberPlate: '',
      email: '',
      address: '',
      addressPlaceId: '',
      addressLat: null,
      addressLng: null,
      isFullTimeEmployee: false,
      color: branchStyle?.background || '#dfe7f6',
      order: attendantOptions.length,
    }).catch((error) => {
      console.error('Failed to save attendant', error);
    });
    setAttendantOptions((current) => [...current, newOption]);
    setAttendantDrafts((current) => ({ ...current, [fullName]: newOption }));
    setNewAttendantName('');
    setNewAttendantBranch('');
  };

  const updateAttendantDraft = (attendantKey, key, value) => {
    setAttendantDrafts((current) => ({
      ...current,
      [attendantKey]: {
        ...((current[attendantKey]) || { fullName: attendantKey, branchKey: '' }),
        [key]: key === 'fullName' ? value.slice(0, 100) : value,
      },
    }));
  };

  const saveAttendantOption = (attendantKey) => {
    if (refuseWhileBoardFailing()) {
      return;
    }
    const draft = attendantDrafts[attendantKey];
    const nextName = draft?.fullName?.trim();
    const nextDisplayName = draft?.displayName?.trim() || nextName;
    const nextBranchKey = draft?.branchKey || '';
    if (!nextName || nextName.length > 100) {
      window.alert('Please enter a name of 100 characters or less.');
      return;
    }
    if (attendantOptions.some((option) => option.fullName !== attendantKey && option.fullName.toLowerCase() === nextName.toLowerCase())) {
      window.alert('That attendant already exists.');
      return;
    }
    const branchStyle = branchStyles[nextBranchKey];
    void upsertLabelOptionMutation({
      columnKey: 'attendants',
      optionKey: nextName,
      name: nextName,
      displayName: nextDisplayName,
      firstName: draft?.firstName || '',
      lastName: draft?.lastName || '',
      cellNumber: draft?.cellNumber || '',
      abbreviation: '',
      branchKey: nextBranchKey,
      vehicleMake: draft?.vehicleMake || '',
      vehicleColor: draft?.vehicleColor || '',
      vehicleNumberPlate: draft?.vehicleNumberPlate || '',
      email: '',
      address: draft?.address || '',
      addressPlaceId: draft?.addressPlaceId || '',
      addressLat: typeof draft?.addressLat === 'number' ? draft.addressLat : null,
      addressLng: typeof draft?.addressLng === 'number' ? draft.addressLng : null,
      isFullTimeEmployee: Boolean(draft?.isFullTimeEmployee),
      color: branchStyle?.background || '#dfe7f6',
      order: attendantOptions.findIndex((option) => option.fullName === attendantKey),
    }).catch((error) => {
      console.error('Failed to save attendant', error);
    });
      if (nextName !== attendantKey) {
        removeLabelOption('attendants', attendantKey);
      }
      setAttendantOptions((current) => current.map((option) => (option.fullName === attendantKey ? {
        ...option,
        fullName: nextName,
        displayName: nextDisplayName,
        firstName: draft?.firstName || '',
        lastName: draft?.lastName || '',
        cellNumber: draft?.cellNumber || '',
        branchKey: nextBranchKey,
        address: draft?.address || '',
        addressPlaceId: draft?.addressPlaceId || '',
        addressLat: typeof draft?.addressLat === 'number' ? draft.addressLat : null,
        addressLng: typeof draft?.addressLng === 'number' ? draft.addressLng : null,
        vehicleMake: draft?.vehicleMake || '',
        vehicleColor: draft?.vehicleColor || '',
        vehicleNumberPlate: draft?.vehicleNumberPlate || '',
        isFullTimeEmployee: Boolean(draft?.isFullTimeEmployee),
      } : option)));
    if (nextName !== attendantKey) {
      replaceEvents((current) => current.map((event) => ({ ...event, attendants: (event.attendants || []).map((item) => item === attendantKey ? nextName : item) })));
      setEventForm((current) => ({ ...current, attendants: (current.attendants || []).map((item) => item === attendantKey ? nextName : item) }));
      setAttendantDrafts((current) => {
        const nextDrafts = { ...current };
        delete nextDrafts[attendantKey];
        nextDrafts[nextName] = {
          ...draft,
          fullName: nextName,
          displayName: nextDisplayName,
          branchKey: nextBranchKey,
          isFullTimeEmployee: Boolean(draft?.isFullTimeEmployee),
        };
        return nextDrafts;
      });
      return;
    }
    setAttendantDrafts((current) => ({ ...current, [attendantKey]: {
      ...draft,
      fullName: nextName,
      displayName: nextDisplayName,
      branchKey: nextBranchKey,
    } }));
  };

  const deleteAttendantOption = async (attendantKey) => {
    const shouldDelete = await requestConfirmation({ title: 'Delete attendant', message: 'Delete attendant ' + attendantKey + '?', confirmLabel: 'Delete', tone: 'danger' });
    if (!shouldDelete || refuseWhileBoardFailing()) {
      return;
    }
    removeLabelOption('attendants', attendantKey);
      setAttendantOptions((current) => current.filter((option) => option.fullName !== attendantKey));
    setAttendantDrafts((current) => {
      const nextDrafts = { ...current };
      delete nextDrafts[attendantKey];
      return nextDrafts;
    });
    replaceEvents((current) => current.map((event) => ({ ...event, attendants: (event.attendants || []).filter((item) => item !== attendantKey) })));
    setEventForm((current) => ({ ...current, attendants: (current.attendants || []).filter((item) => item !== attendantKey) }));
  };

  const openAttendantSelector = (eventId) => {
    setActiveRowId(eventId);
    setAttendantEditorEventId(eventId);
  };

  const toggleAttendantOnEvent = (eventId, attendantName) => {
    const attendantBranchKey = attendantBranchMap[attendantName] || '';
    const canManageThisAttendant = !hasUserAttendantBranchRestrictions || (attendantBranchKey && currentUserAssignedBranches.includes(attendantBranchKey));
    updateEvent(eventId, (event) => {
      const currentAttendants = event.attendants || [];
      const hasAttendant = currentAttendants.includes(attendantName);
      if (!canManageThisAttendant) {
        return event;
      }
      return {
        ...event,
        attendants: hasAttendant ? currentAttendants.filter((item) => item !== attendantName) : [...currentAttendants, attendantName],
      };
    });
  };

    const hasCurrentUserClerkMismatch = Boolean(clerkUser && currentUser?.clerkId && currentUser.clerkId !== clerkUser.id);
    const isUserSyncing = Boolean(
      clerkUser &&
      (
        (!currentUser && userSyncKeyRef.current === clerkUser.id) ||
        hasCurrentUserClerkMismatch
      )
    );

  if (currentUser === undefined || isUserSyncing || (canAccessDashboard && workspaceRecords === undefined)) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-brand">SelfieBox Events</div>
          <h1>Loading your account</h1>
          <p>Please wait while Clerk connects your session.</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-brand">SelfieBox Events</div>
          <h1>Finalising your account</h1>
          <p>Please wait while we create your user profile.</p>
        </div>
      </div>
    );
  }

  if (!currentUser.isApproved || !currentUser.isActive) {
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-brand">SelfieBox Events</div>
          <h1>Waiting for approval</h1>
          <p>Your account has been created, but an administrator still needs to approve and activate it before you can access the dashboard.</p>
          <div className="auth-form">
            <button className="ghost-button" type="button" onClick={() => void signOut()}>Sign out</button>
          </div>
        </div>
      </div>
    );
  }

  return (
      <div className="app-shell">
        <div className="dashboard-ambient" aria-hidden="true">
          <span className="dashboard-ambient-glow dashboard-ambient-glow--tr" />
          <span className="dashboard-ambient-glow dashboard-ambient-glow--bl" />
          <span className="dashboard-ambient-glow dashboard-ambient-glow--l" />
        </div>
        <header className="topbar compact">
          <div className="topbar-brand">
            <span className="topbar-logo" role="img" aria-label="SelfieBox"><span className="topbar-logo-selfie">Selfie</span><span className="topbar-logo-box">Box</span><span className="topbar-logo-reg" aria-hidden="true">®</span><span className="topbar-logo-spark" aria-hidden="true"><img src="/images/logo/selfiebox-original-x-stripes-solid.webp" alt="" width="180" height="176" /></span></span>
            <div className="topbar-title-wrap">
              <h1>Events Dashboard <span className="title-year">
                <button className="title-year-button" type="button" aria-haspopup="menu" aria-expanded={yearMenuOpen} onMouseDown={(event) => event.stopPropagation()} onClick={() => setYearMenuOpen((open) => !open)}>{selectedWorkspaceYear}<svg className="title-year-caret" width="15" height="15" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
                {yearMenuOpen ? (
                  <div className="title-year-menu" role="menu" onMouseDown={(event) => event.stopPropagation()}>
                    {workspaceYears.map((year) => <button key={year} type="button" role="menuitem" className={`title-year-option${Number(year) === Number(selectedWorkspaceYear) ? ' is-selected' : ''}`} onClick={() => { setSelectedWorkspaceYear(Number(year)); setYearMenuOpen(false); }}>{year}</button>)}
                    {['admin', 'manager'].includes(currentUser.role) ? <button type="button" role="menuitem" className="title-year-option title-year-add" onClick={() => { setYearMenuOpen(false); setShowWorkspaceModal(true); }}>+ Add Year</button> : null}
                  </div>
                ) : null}
              </span></h1>
            </div>
          </div>
        <div className="topbar-actions compact-actions">
          {currentUser.role === 'admin' ? (
            <div className="topbar-admin-actions">
              <button className="turnover-top-icon" type="button" title="Information & Reporting" aria-label="Information & Reporting" onClick={() => openInfoPage('turnover')}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg></button>
            </div>
          ) : null}
          <div className="profile-menu-wrap">
            <button className="profile-pill" type="button" title={`${currentUser.firstName} ${currentUser.surname}`} aria-haspopup="menu" aria-expanded={profileMenuOpen} onClick={() => setProfileMenuOpen((open) => !open)}><span className="profile-pill-media">{currentUser.profilePic ? <img className="profile-pill-image" src={currentUser.profilePic} alt={`${currentUser.firstName} ${currentUser.surname}`} /> : initials}</span></button>
            {profileMenuOpen ? (
              <div className="profile-menu" role="menu" onMouseDown={(event) => event.stopPropagation()}>
                <div className="profile-menu-name">{currentUser.firstName} {currentUser.surname}</div>
                <button type="button" role="menuitem" onClick={() => { setProfileMenuOpen(false); setShowProfileModal(true); }}>Profile</button>
                {currentUser.role === 'admin' ? <button type="button" role="menuitem" onClick={() => { setProfileMenuOpen(false); setShowUsersModal(true); }}>Manage Users</button> : null}
                {currentUser.role === 'admin' ? <button type="button" role="menuitem" onClick={() => { setProfileMenuOpen(false); openInfoPage('turnover'); }}>Info &amp; Reporting</button> : null}
              </div>
            ) : null}
          </div>
        </div>
      </header>

        <section className="board-shell">
        <div className="board-toolbar compact-toolbar">
          <div className="filters-grid compact-filters single-row-tools">
            <div className={["search-input-wrap", newOnlyMode || groupFilterId ? "is-paused" : ""].join(" ").trim()} title={newOnlyMode ? 'Search is paused while New is on' : (groupFilterId ? 'Search is paused while a linked booking is shown' : undefined)}>
              <input className="text-input search-wide search-input" aria-label="Search events" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" disabled={newOnlyMode || Boolean(groupFilterId)} />
              {search && !newOnlyMode && !groupFilterId ? <button className="search-clear-button" type="button" aria-label="Clear search" onClick={() => setSearch('')}>x</button> : null}
            </div>
            {hasNewRequests ? (
              <button
                className={["new-requests-button", newOnlyMode ? "is-active" : ""].join(" ").trim()}
                type="button"
                title={newOnlyMode ? 'Showing all new web requests - search and filters are paused. Click to go back.' : 'Show all new web requests (pauses search and filters)'}
                aria-pressed={newOnlyMode}
                onClick={() => { setFiltersOpen(false); setNewOnlyMode((current) => !current); }}
              >
                New
                <span className="new-requests-count">{newRequestCount}</span>
              </button>
            ) : null}
            {otherYearNewRequests.map((entry) => (
              <button
                key={entry.year}
                className="new-requests-button new-requests-year-button"
                type="button"
                title={`${entry.count} new web request${entry.count === 1 ? '' : 's'} on the ${entry.year} board. Click to open that board and show them.`}
                onClick={() => openNewRequestsForYear(entry.year)}
              >
                New {entry.year}
                <span className="new-requests-count">{entry.count}</span>
              </button>
            ))}
            <div className={["filter-button-wrap", newOnlyMode ? "is-paused" : ""].join(" ").trim()} title={newOnlyMode ? 'Filters are paused while New is on' : undefined}>
              <button
                className={[
                  "ghost-button",
                  "filter-button",
                  "filter-open-button",
                  hasActiveFilters ? "is-active" : ""
                ].join(" ").trim()}
                type="button"
                disabled={newOnlyMode}
                onClick={() => setFiltersOpen(true)}
              >
                Filter
              </button>
              {hasActiveFilters && !newOnlyMode ? <button className="filter-clear-mini-button" type="button" aria-label="Clear filters" onClick={(event) => { event.stopPropagation(); clearFilters(); }}>x</button> : null}
            </div>
            {groupFilterInfo && !newOnlyMode ? <button className="group-filter-chip" type="button" title="Showing only the rows of this linked booking. Click to show everything again." onClick={() => setGroupFilterId('')}><span className="group-filter-chip-icon" aria-hidden="true">&#9939;</span><span className="group-filter-chip-text">{groupFilterInfo.name} · {groupFilterInfo.count} linked {groupFilterInfo.count === 1 ? 'row' : 'rows'}</span><span className="group-filter-chip-close" aria-hidden="true">x</span></button> : null}
            {savedFilterViews.length ? (
              <div className={["saved-filter-chip-stack", newOnlyMode ? "is-paused" : ""].join(" ").trim()} title={newOnlyMode ? 'Filters are paused while New is on' : undefined}>
                <div className="saved-filter-chip-label">Saved Filters</div>
                <div className="saved-filter-chip-row">
                  {savedFilterViews.map((view) => (
                    <div
                      className={["saved-filter-chip", activeSavedFilterViewId === view.id ? "is-active" : ""].join(" ").trim()}
                      key={view.id}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        if (newOnlyMode) return;
                        void requestDeleteSavedFilterView(view);
                      }}
                      title="Right-click to delete"
                    >
                      <button className="saved-filter-chip-button" type="button" disabled={newOnlyMode} onClick={() => (activeSavedFilterViewId === view.id ? clearFilters() : applySavedFilterView(view))}>{view.name}</button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <div className="board-toolbar-actions">
            {currentUser.role === 'admin' ? <button className="workspace-text-button board-export-link board-toolbar-icon" type="button" title="Export to Excel" aria-label="Export to Excel" onClick={exportWorkspaceToExcel}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg></button> : null}
            <button className="workspace-text-button board-activities-link board-toolbar-icon" type="button" title="Activities" aria-label="Activities" onClick={() => setActivitiesOpen(true)}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg></button>
          </div>
        </div>
        <BoardLoadNotice loads={[boardLoad]} editingPaused />
        <div className="board-scroll-frame">
        <div className="board-surface" ref={boardSurfaceRef} style={{ '--board-columns': boardColumnTemplate, '--board-width': `${boardWidth}px` }}>
          {orderedMonths.map((month) => {
            const monthItems = eventsByMonth[month] || [];
            const totalsByColumn = visibleColumns.reduce((accumulator, column) => {
              if (column.type !== 'number') {
                return accumulator;
              }

              const total = monthItems.reduce((sum, event) => {
                const rawValue = column.isCustom ? (event.customFields || {})[column.key] : event[column.key];
                return sum + parseNumericCellValue(rawValue);
              }, 0);

              accumulator[column.key] = total;
              return accumulator;
            }, {});
            const upcomingCount = monthItems.filter((event) => event.status === 'In Progress').length;
            const completedCount = monthItems.filter((event) => event.status === 'Event Completed').length;
              const fullyPaidCount = monthItems.filter((event) => event.accounts === '100%').length;
            return (
              <section className={`month-section ${collapsedMonths[month] ? 'is-collapsed-month' : 'is-expanded-month'} ${monthAccentClass[month]} ${draggedMonth === month ? 'is-dragging-month' : ''} ${dragOverMonth === month ? 'is-drag-target-month' : ''}`} key={month} style={{ minWidth: `${boardWidth}px` }}>
                <button className="month-header" type="button" draggable onDragStart={() => startMonthDrag(month)} onDragOver={(event) => handleMonthDragOver(event, month)} onDrop={() => void handleMonthDrop(month)} onDragEnd={endMonthDrag} onClick={() => toggleMonth(month)}>
                  <div className="month-header-main">
                    <strong>{month} {selectedWorkspaceYear}</strong>
                    <div className="month-header-stats">
                      <span><strong>{monthItems.length}</strong> events</span>
                      <span><strong>{upcomingCount}</strong> Upcoming Events</span>
                      <span><strong>{completedCount}</strong> Completed Events</span>
                      <span><strong>{fullyPaidCount}</strong> Fully Paid</span>
                    </div>
                  </div>
              <div className="month-header-actions">{!collapsedMonths[month] && ['admin', 'manager'].includes(currentUser.role) ? <button className="month-export-button month-export-icon month-commission-icon" type="button" title="Commission" aria-label="Commission" onClick={(event) => { event.preventDefault(); event.stopPropagation(); openCommissionDialog(month); }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="19" x2="5" y1="5" y2="19" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></svg></button> : null}{!collapsedMonths[month] && ['admin', 'manager'].includes(currentUser.role) ? <button className="month-export-button month-export-icon month-logistics-icon" type="button" title="Logistics" aria-label="Logistics" onClick={(event) => { event.preventDefault(); event.stopPropagation(); openLogisticsDialog(month); }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2" /><path d="M15 18H9" /><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></svg></button> : null}<button className="month-export-button month-export-icon" type="button" title="Export to Excel" aria-label="Export to Excel" onClick={(event) => { event.preventDefault(); event.stopPropagation(); exportMonthToExcel(month, monthItems); }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg></button></div>
                </button>
                {!collapsedMonths[month] ? (
                  <>
                    <div className="board-row board-header month-board-header" style={{ gridTemplateColumns: boardColumnTemplate, width: `${boardWidth}px` }} onClick={() => setAdminMenuColumn(null)}>
                      {visibleColumns.map((column) => (
                      <div className={`cell cell-${column.key} ${draggedColumnKey === column.key ? 'is-dragging-column' : ''} ${dragOverColumnKey === column.key ? 'is-drag-target' : ''}`} key={`${month}-${column.key}`} draggable={allColumns.findIndex((entry) => entry.key === column.key) > allColumns.findIndex((entry) => entry.key === 'accounts')} style={column.isCustom && column.type === 'singleItem' ? { width: `${getRenderedColumnWidth(column)}px`, minWidth: `${getRenderedColumnWidth(column)}px` } : undefined} onDragStart={() => startColumnDrag(column.key)} onDragOver={(event) => handleColumnDragOver(event, column.key)} onDrop={() => void handleColumnDrop(column.key)} onDragEnd={endColumnDrag} onContextMenu={(event) => {
                          if (!canConfigureBoard) return;
                          event.preventDefault();
                          setAdminMenuColumn(column.key);
                          setAdminMenuPosition({ top: event.clientY + 4, left: event.clientX + 4 });
                        }}>
                          <div className="column-header-label">{displayColumnLabel(column)}</div>
                        {adminMenuColumn === column.key ? <div className="admin-menu" style={{ top: adminMenuPosition.top, left: adminMenuPosition.left }} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}><button type="button" onClick={() => renameColumn(column.key)}>Rename header</button>{currentUser.role === 'admin' ? <button type="button" onClick={() => openRightsManager(column.key)}>Manage rights</button> : null}{column.key === 'branch' ? <button type="button" onClick={openBranchManager}>Add/Edit item</button> : null}{column.key === 'products' ? <button type="button" onClick={openProductManager}>Add/Edit item</button> : null}{column.key === 'status' ? <button type="button" onClick={openStatusManager}>Add/Edit item</button> : null}{['paymentStatus', 'accounts', 'vinyl', 'gsAi', 'imagesSent', 'snappic'].includes(column.key) ? <button type="button" onClick={() => openManagedSingleManager(column.key)}>Add/Edit item</button> : null}{column.key === 'attendants' ? <button type="button" onClick={openAttendantManager}>Add/Edit item</button> : null}{customColumns.some((customColumn) => customColumn.key === column.key && ['singleItem', 'multiItem'].includes(customColumn.type)) ? <button type="button" onClick={() => openCustomOptionManager(column.key)}>Add/Edit item</button> : null}{column.isCustom && currentUser.role === 'admin' ? <button type="button" onClick={() => deleteCustomColumn(column.key)}>Delete column</button> : null}</div> : null}
                        </div>
                      ))}
                      {canConfigureBoard ? <button className="cell cell-actions add-column-trigger" type="button" onClick={() => setShowAddColumnModal(true)}>+</button> : <div className="cell cell-actions" />}
                    </div>
                    {monthItems.length > 0 ? monthItems.map((event) => <div key={event.id} ref={(node) => setEventRowRef(event.id, node)} onBlur={() => boardSaveScheduler.flush(event.id)} onKeyDown={(keyEvent) => { if (keyEvent.key === 'Enter' && keyEvent.target.tagName === 'INPUT') boardSaveScheduler.flush(event.id); }} className={["board-row", "board-entry", getEventDayShadeClass(event), event.status === 'Web Request' ? "is-new-request" : "", event.digitalOnly ? "is-digital-only" : "", highlightedRowId === event.id ? "is-active" : ""].join(" ").trim()} style={{ gridTemplateColumns: boardColumnTemplate, width: `${boardWidth}px` }}>{visibleColumns.map((column) => <div className={`cell cell-${column.key}`} key={column.key} style={column.isCustom && column.type === 'singleItem' ? { width: `${getRenderedColumnWidth(column)}px`, minWidth: `${getRenderedColumnWidth(column)}px` } : undefined}>{renderCell({ columnKey: column.key, event, openDrawer, updateEventField, updateEventLocationText, applyEventLocation, updateEventCustomField, dateEditor, setDateEditor, openDateEditor, closeDateEditor, applyEventDate, openBranchSelector, openProductSelector, openStatusSelector, openManagedSingleSelector, openAttendantSelector, openCustomOptionSelector, branchStyles, branchFullNames, productStyles, productFullNames, statusStyles, managedSingleStyles, attendantStyles, customItemStyles, customColumns, customColumnWidths, setActiveRowId, openLocationPreview, mainNameSuggestions, hoursSuggestions, canEdit: !boardFailing && (effectiveColumnRights[column.key]?.canEdit ?? true), allowPastDates: currentUser?.role === 'admin' || isPastEvent(event), creatorProfileMap, groupSizes, groupFilterId, toggleGroupFilter })}</div>)}<div className="cell cell-actions"><button className="row-copy" type="button" title="Copy / clone row" onClick={() => duplicateEvent(event.id)} disabled={!canManageRows}>C</button><button className="row-delete" type="button" title="Delete" onClick={() => deleteEvent(event.id)} disabled={!canManageRows || (isPastEvent(event) && currentUser?.role !== 'admin')}>X</button></div></div>) : <div className="empty-month">{boardFailing && liveEvents === undefined ? 'Loading the board...' : 'No events in this month yet.'}</div>}
                    <button className="add-inline-row" type="button" onClick={() => addBlankEvent(month)} disabled={!canManageRows || (isPastMonth(month, selectedWorkspaceYear) && currentUser?.role !== 'admin')}><span className="add-inline-label">+ Add Event</span></button>
                    <div className="board-row totals-row" style={{ gridTemplateColumns: boardColumnTemplate, width: `${boardWidth}px` }}>{visibleColumns.map((column) => <div className={`cell cell-${column.key}`} key={column.key}>{column.key === 'name' ? <strong>Totals</strong> : column.type === 'number' ? currencyFormatter.format(totalsByColumn[column.key] || 0) : ''}</div>)}<div className="cell cell-actions" /></div>
                  </>
                ) : null}
              </section>
            );
          })}
        </div>
        </div>
      </section>

      <footer className="app-footer"><span>Total events completed for {selectedWorkspaceYear} is {selectedYearCompletedCount}</span><button className="footer-version-button" type="button" title="View changelog" onClick={() => setShowChangelogModal(true)}>V2.0</button><span>Software developed by SelfieBox - All rights reserved</span></footer>
            {showWebsiteStats ? <WebsiteStatsPage onClose={() => setShowWebsiteStats(false)} isAdmin={currentUser?.role === 'admin'} canAccess={canAccessDashboard} initialTab={statsInitialTab} turnover={{ region: turnoverRegion, setRegion: setTurnoverRegion, regionOptions: turnoverRegionOptions, netProfitPct: turnoverNetProfitPct, setNetProfitPct: setTurnoverNetProfitPct, rows: turnoverRows, exportToExcel: exportTurnoverToExcel, isLoading: liveTurnoverRecords === undefined, loadFailed: liveTurnoverRecords === null, refresh: () => setTurnoverRefreshKey((key) => key + 1) }} reports={{ year: selectedWorkspaceYear, canAccess: canAccessDashboard, role: currentUser?.role, isAdmin: currentUser?.role === 'admin', branchOptions, productOptions, customColumns, branchFullNames, productFullNames, productStyles, statusStyles, branchStyles, attendantRecordMap, attendantStyles }} /> : null}

      <div className={`drawer-scrim ${drawerOpen || activitiesOpen ? 'is-visible' : ''}`} onClick={() => { closeDrawer(); setActivitiesOpen(false); }} />
      <aside className={`event-drawer board-activities-drawer ${activitiesOpen ? 'is-open' : ''}`}>
        <div className="drawer-header"><div><div className="topbar-kicker">Activities</div><h3>Board activities</h3></div><button className="drawer-close" type="button" onClick={() => setActivitiesOpen(false)}>x</button></div>
        <section className="drawer-card"><h4>{selectedWorkspaceYear} workspace</h4><div className="activity-list board-activity-list">{workspaceActivityEntries === undefined ? (activitiesOpen ? <div className="inline-loading" role="status"><span className="inline-spinner" aria-hidden="true" />Loading activities&hellip;</div> : null) : boardActivities.length ? boardActivities.map((entry) => <ActivityEntry entry={{ ...entry, text: entry.text }} eventName={entry.eventName} eventKey={entry.eventKey} onEventClick={openEventById} title={`${entry.eventName}: ${entry.text}`} />) : <div className="empty-month">No board activities yet.</div>}</div></section>
      </aside>
        <aside className={`event-drawer ${drawerOpen ? 'is-open' : ''}`}>
          {selectedEvent ? <><div className="drawer-header"><div><div className="topbar-kicker">Event drawer</div><h3>{selectedEvent.name || 'New event'}</h3><p className="drawer-meta">{[formatDateDisplay(selectedEvent.date), selectedEvent.hours, (selectedEvent.branch || []).map((item) => branchFullNames[item] || item).join(', ')].filter(Boolean).join('   ')}</p>{selectedEvent.bookingGroupId ? <div className="drawer-group-note"><span>⛓ Linked booking{linkedGroupInfo && linkedGroupInfo.members ? `: ${linkedGroupInfo.members.length} rows — ${linkedGroupInfo.members.map((m) => `${formatDateDisplay(m.date) || '?'} ${(m.branch || []).join('/')}`).join(', ')}` : ''}. Quote, invoice, status, notes, custom columns, files and updates are shared.</span><button className="ghost-button" type="button" onClick={() => void unlinkSelectedFromGroup(selectedEvent.id)}>Unlink this row</button></div> : null}{selectedEvent.location ? <div className="drawer-location-row"><span className="drawer-location-text" title={selectedEvent.location}>{selectedEvent.location}</span>{typeof selectedEvent.locationLat === 'number' && typeof selectedEvent.locationLng === 'number' ? <button className="location-pin-button drawer-location-pin" type="button" title="View map" onClick={() => openLocationPreview(selectedEvent)}>{renderPinIcon()}</button> : null}</div> : null}{selectedEvent.duplicatedFromEventKey ? <button className="drawer-duplicate-source" type="button" onClick={() => openEventById(selectedEvent.duplicatedFromEventKey)}>{`Duplicated from ${selectedEvent.duplicatedFromEventName || selectedEvent.duplicatedFromEventKey}`}</button> : null}</div><button className="drawer-close" type="button" onClick={closeDrawer}>x</button></div><div className="drawer-tabs">{[{ id: 'updates', label: 'Updates' }, { id: 'files', label: 'Files' }, { id: 'booking', label: 'Booking' }, { id: 'activity', label: 'Logs' }].map((tab) => <button className={drawerTab === tab.id ? 'is-active' : ''} key={tab.id} type="button" onClick={() => setDrawerTab(tab.id)}>{tab.label}</button>)}</div>{drawerTab === 'updates' ? <div className="drawer-section-stack"><section className="drawer-card"><h4>Updates / Notes</h4><textarea rows={4} value={draftUpdate} onChange={(event) => { const nextValue = event.target.value; setDraftUpdate(nextValue); setDraftUpdatesByEvent((current) => selectedEvent ? ({ ...current, [selectedEvent.id]: nextValue }) : current); }} placeholder="Click and type. Your note stays here until you click Update." /><div className="modal-actions"><button className="primary-button" type="button" onClick={saveQuickUpdate}>Update</button></div></section><section className="drawer-card"><h4>Update History</h4><div className="activity-list">{selectedEventUpdates.map((entry) => <ActivityEntry entry={entry} title={entry.text} />)}</div></section></div> : null}{drawerTab === 'files' ? <div className="drawer-section-stack"><section className={`drawer-card file-upload-dropzone ${isFileDropActive ? 'is-drag-over' : ''}`} onDragEnter={(event) => { event.preventDefault(); setIsFileDropActive(true); }} onDragOver={(event) => { event.preventDefault(); setIsFileDropActive(true); }} onDragLeave={(event) => { event.preventDefault(); if (event.currentTarget === event.target) setIsFileDropActive(false); }} onDrop={(event) => { void handleFileDrop(event); }}><h4>Upload files</h4><p className="file-upload-types">PDF, JPG, PNG, JPEG</p><button className="primary-button" type="button" onClick={openEventFilePicker}>Upload file</button><p className="file-drop-hint">or drag and drop files here</p><input ref={eventFileInputRef} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" style={{ display: 'none' }} onChange={handleEventFileSelection} /></section>{pdfReadFailures.filter((item) => item.eventKey === selectedEvent.id).map((item) => <div className="pdf-read-failure" role="alert" key={item.storageId}><span><strong title={item.name}>{item.name}</strong> uploaded, but the quote/invoice number couldn&rsquo;t be read.</span><button className="ghost-button" type="button" disabled={item.retrying} onClick={() => void runPdfNumberExtraction(item)}>{item.retrying ? 'Retrying…' : 'Retry'}</button><button className="pdf-read-failure-dismiss" type="button" aria-label="Dismiss" onClick={() => setPdfReadFailures((current) => current.filter((entry) => entry.storageId !== item.storageId))}>x</button></div>)}<section className="drawer-card"><h4>Files</h4><div className="file-list">{eventFileEntries === undefined ? <div className="inline-loading" role="status"><span className="inline-spinner" aria-hidden="true" />Loading files&hellip;</div> : selectedEventFiles.length === 0 ? <div className="file-list-empty">No files uploaded yet.</div> : selectedEventFiles.map((file) => <article className="file-card" key={file.id}><button className="file-delete" type="button" aria-label="Delete file" onClick={() => deleteEventFile(file.id)}>x</button><div className="file-card-main"><span>{file.type}</span><strong className="file-name" title={file.name}>{file.url ? <button className="file-name-button" type="button" title={file.name} onClick={() => openEventFilePreview(file)}>{file.name}</button> : file.name}</strong><div className="file-card-meta-line"><p>{file.size || ''}</p><small>{`Uploaded by ${file.uploadedBy || 'Unknown'}`}</small></div></div></article>)}</div></section></div> : null}{drawerTab === 'booking' ? <div className="drawer-section-stack"><section className="drawer-card booking-link-card"><h4>Booking link</h4><p>Generate a unique booking form link for this event. The completed form is stored below and stays editable only through the booking link.</p><div className="modal-actions booking-link-actions">{selectedEventBooking?.token ? <button className="primary-button" type="button" onClick={() => openBookingLink(selectedEventBooking.token)}>Open link</button> : <button className="primary-button" type="button" onClick={() => void generateBookingLink()} disabled={isPastEvent(selectedEvent)}>Generate Booking Link</button>}</div>{selectedEventBooking?.token ? <div className="booking-link-summary"><label><span>Active link</span><input className="text-input locked-input booking-link-input" readOnly value={buildBookingLinkUrl(selectedEventBooking.token)} onClick={() => void copyBookingLink(selectedEventBooking.token)} title="Click to copy booking link" /></label><div className="booking-link-meta"><span>Click the link field to copy the booking link.</span><span>This booking link stays editable through the event day and locks from the day after the event.</span>{selectedEventBooking.isLocked ? <span>Form is now locked for editing.</span> : null}{selectedEventBooking.submittedAt ? <span>Last submitted: {formatSouthAfricaTimestamp(selectedEventBooking.submittedAt)}</span> : <span>Not submitted yet</span>}</div></div> : <div className="empty-month">{isPastEvent(selectedEvent) ? 'Booking links are disabled for past events.' : 'No booking link generated yet.'}</div>}</section><section className="drawer-card"><h4>Booking form data</h4>{selectedEventBooking ? <BookingDrawerSummary booking={selectedEventBooking} /> : <div className="empty-month">Generate the booking link to start collecting booking information.</div>}</section></div> : null}{drawerTab === 'activity' ? <section className="drawer-card"><h4>All activity</h4><div className="activity-list">{selectedEventActivity.map((entry) => <ActivityEntry entry={entry} title={entry.text} />)}</div></section> : null}</> : null}
        </aside>

      {saveFailures.length ? (
        <div className="save-failure-stack" role="alert">
          {saveFailures.map((failure) => (
            <div className="save-failure" key={failure.eventId}>
              <span><strong>Not saved:</strong> {failure.name}{failure.reason ? ` - ${failure.reason}` : ''}</span>
              <button type="button" className="ghost-button" onClick={() => retryFailedSave(failure.eventId)}>Retry</button>
              <button type="button" className="ghost-button" onClick={() => discardFailedSave(failure.eventId)}>Discard my change</button>
            </div>
          ))}
        </div>
      ) : null}

      {previewFile ? <div className="modal-scrim" onClick={closeEventFilePreview}><div className="modal-panel file-preview-panel" role="dialog" aria-modal="true" aria-label={previewFile.name} onClick={(event) => event.stopPropagation()}><div className="modal-header"><h3 title={previewFile.name}>{previewFile.name}</h3></div><div className="file-preview-body">{isPreviewImage(previewFile) ? <img className="file-preview-image" src={previewFile.url} alt={previewFile.name} /> : null}{!isPreviewImage(previewFile) && isPreviewPdf(previewFile) ? <iframe className="file-preview-frame" src={`${previewFile.url.split('#')[0]}#view=FitH&navpanes=0&toolbar=1`} title={previewFile.name} /> : null}{!isPreviewImage(previewFile) && !isPreviewPdf(previewFile) ? <div className="empty-month">This file cannot be previewed here yet.</div> : null}</div><div className="modal-actions"><a className="primary-button file-preview-link" href={previewFile.url} target="_blank" rel="noreferrer">Open in new tab</a></div></div></div> : null}

      {locationPreview ? <div className="modal-scrim" onClick={closeLocationPreview}><div className="modal-panel map-preview-panel" role="dialog" aria-modal="true" aria-label={locationPreview.title} onClick={(event) => event.stopPropagation()}><div className="modal-header"><div><h3>{locationPreview.title}</h3><p className="map-preview-address" title={locationPreview.address}>{locationPreview.address}</p></div><button className="modal-close-x" type="button" onClick={closeLocationPreview}>x</button></div><LocationMapPreview location={locationPreview} /><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => void shareLocationPreview()}>Share</button><a className="ghost-button file-preview-link" href={buildGoogleMapsExternalUrl(locationPreview)} target="_blank" rel="noreferrer">Open in Google Maps</a></div></div></div> : null}

      {renameDialog.isOpen ? <ModalShell title="Rename header" onClose={closeRenameDialog}><div className="simple-stack"><label className="full-span"><span>Header name</span><input className="text-input" value={renameDialog.value} onChange={(event) => setRenameDialog((current) => ({ ...current, value: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); saveRenamedColumn(); } }} autoFocus /></label><div className="modal-actions"><button className="ghost-button" type="button" onClick={closeRenameDialog}>Cancel</button><button className="primary-button" type="button" onClick={saveRenamedColumn}>Save</button></div></div></ModalShell> : null}

      {rightsColumnKey ? <ModalShell title={`Manage rights for ${displayColumnLabel(allColumns.find((column) => column.key === rightsColumnKey) || { key: rightsColumnKey, label: rightsColumnKey, isCustom: false })}`} onClose={() => setRightsColumnKey('')}><div className="rights-modal"><section className="rights-section"><h4>Roles</h4><div className="rights-scroll">{['manager', 'user'].map((role) => { const permission = getColumnPermission(rightsColumnKey, 'role', role); const canView = permission?.canView ?? true; const canEdit = permission?.canEdit ?? true; return <div className="rights-row" key={role}><div className="rights-subject"><strong>{formatRole(role)}</strong><small>{permission ? 'Override active' : 'Inherited'}</small></div><label><input type="checkbox" checked={canView} onChange={(event) => void saveColumnPermission(rightsColumnKey, 'role', role, { canView: event.target.checked })} />View</label><label><input type="checkbox" checked={canEdit} disabled={!canView} onChange={(event) => void saveColumnPermission(rightsColumnKey, 'role', role, { canEdit: event.target.checked })} />Edit</label><button className="ghost-button compact-manager-button" type="button" onClick={() => void clearColumnPermission(rightsColumnKey, 'role', role)} disabled={!permission}>Clear</button></div>; })}</div></section><section className="rights-section"><h4>Users</h4><div className="rights-scroll">{users.filter((user) => user.role !== 'admin').map((user) => { const permission = getColumnPermission(rightsColumnKey, 'user', user.id); const canView = permission?.canView ?? true; const canEdit = permission?.canEdit ?? true; return <div className="rights-row" key={user.id}><div className="rights-subject"><strong>{user.firstName} {user.surname}</strong><small>{permission ? 'Override active' : 'Inherited'} ? {formatRole(user.role)}</small></div><label><input type="checkbox" checked={canView} onChange={(event) => void saveColumnPermission(rightsColumnKey, 'user', user.id, { canView: event.target.checked })} />View</label><label><input type="checkbox" checked={canEdit} disabled={!canView} onChange={(event) => void saveColumnPermission(rightsColumnKey, 'user', user.id, { canEdit: event.target.checked })} />Edit</label><button className="ghost-button compact-manager-button" type="button" onClick={() => void clearColumnPermission(rightsColumnKey, 'user', user.id)} disabled={!permission}>Clear</button></div>; })}</div></section></div></ModalShell> : null}
      {filtersOpen ? <ModalShell title="Filters" onClose={() => setFiltersOpen(false)} hideCloseButton><div className="filter-popup-scroll"><div className="filter-popup"><FilterGroup title="Branches" options={branchOptions.map((option) => ({ value: option.abbreviation, label: option.fullName }))} selected={selectedBranches} onToggle={(value) => toggleSelection(setSelectedBranches, value)} styles={branchStyles} /><FilterGroup title="Products" options={productOptions.map((option) => ({ value: option.abbreviation, label: option.fullName }))} selected={selectedProducts} onToggle={(value) => toggleSelection(setSelectedProducts, value)} styles={productStyles} /><FilterGroup title="Statuses" options={statusNames} selected={selectedStatuses} onToggle={(value) => toggleSelection(setSelectedStatuses, value)} styles={statusStyles} /><FilterGroup title="Payment" options={getManagedOptionNames(managedSingleOptions, 'paymentStatus')} selected={selectedPayments} onToggle={(value) => toggleSelection(setSelectedPayments, value)} styles={managedSingleStyles.paymentStatus || {}} /><FilterGroup title="Attendants" options={branchScopedAttendantOptions.map((option) => ({ value: option.fullName, label: option.displayName || option.fullName }))} selected={selectedAttendants} onToggle={(value) => toggleSelection(setSelectedAttendants, value)} styles={attendantStyles} /></div></div><div className="modal-actions filter-popup-actions"><button className="ghost-button" type="button" onClick={clearFilters}>Clear filter</button><button className="ghost-button filter-save-button" type="button" onClick={openSaveCustomViewModal}>Save Custom View</button><button className="primary-button" type="button" onClick={() => setFiltersOpen(false)}>Apply</button></div></ModalShell> : null}
      {saveFilterViewModalOpen ? <ModalShell title="Save custom view" onClose={() => setSaveFilterViewModalOpen(false)}><div className="simple-stack"><label><span>Name</span><input className="text-input" maxLength={15} value={newFilterViewName} onChange={(event) => setNewFilterViewName(event.target.value.slice(0, 15))} autoFocus /></label><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setSaveFilterViewModalOpen(false)}>Cancel</button><button className="primary-button" type="button" onClick={saveCustomFilterView}>Save</button></div></div></ModalShell> : null}
      {showChangelogModal ? (
        <ModalShell title="Changelog - V1.3.002" onClose={() => setShowChangelogModal(false)} closeOnScrimClick={false}>
          <div className="changelog-modal">
            {CHANGELOG_VERSIONS.map((release) => (
              <section className="changelog-version" key={release.version}>
                <h3>{release.version}</h3>
                {release.sections.map((section) => (
                  <section className="changelog-section" key={`${release.version}-${section.title}`}>
                    <h4>{section.title}</h4>
                    <ul>
                      {section.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </section>
                ))}
              </section>
            ))}
            <div className="modal-actions">
              <button className="primary-button" type="button" onClick={() => setShowChangelogModal(false)}>
                Close
              </button>
            </div>
          </div>
        </ModalShell>
      ) : null}
      {commissionDialog.isOpen ? (
        <ModalShell title={`Commission - ${commissionDialog.month} ${selectedWorkspaceYear}`} onClose={closeCommissionDialog} closeOnScrimClick={false} panelClassName="commission-modal-panel">
          <div className="commission-sheet">
            <BoardLoadNotice loads={[boardLoad, previousCommissionYearLoad]} overrideMessage={commissionSheetMissingDecember ? COMMISSION_DECEMBER_MISSING_MESSAGE : ''} />
            <div className="commission-toolbar">
              <label>
                <span>Attendant</span>
                <select
                  value={commissionDialog.attendant}
                  onChange={(event) => {
                    commissionOverridesLoadedKeyRef.current = '';
                    setCommissionDialog((current) => ({ ...current, attendant: event.target.value, overrides: {} }));
                  }}
                >
                  <option value="">Select attendant</option>
                  {commissionAttendantNames.map((name) => (
                    <option key={name} value={name}>
                      {getAttendantDisplayName(name)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="commission-periods">
                {currentCommissionAttendantRecord?.isFullTimeEmployee ? (
                  <span className="commission-period-badge">26th previous month to 25th current month</span>
                ) : (
                  <>
                    <button
                      className={["ghost-button", commissionDialog.period === 'all' ? 'is-active' : ''].join(' ').trim()}
                      type="button"
                      onClick={() => setCommissionDialog((current) => ({ ...current, period: 'all' }))}
                    >
                      Whole Month
                    </button>
                    <button
                      className={["ghost-button", commissionDialog.period === 'firstHalf' ? 'is-active' : ''].join(' ').trim()}
                      type="button"
                      onClick={() => setCommissionDialog((current) => ({ ...current, period: 'firstHalf' }))}
                    >
                      15th
                    </button>
                    <button
                      className={["ghost-button", commissionDialog.period === 'secondHalf' ? 'is-active' : ''].join(' ').trim()}
                      type="button"
                      onClick={() => setCommissionDialog((current) => ({ ...current, period: 'secondHalf' }))}
                    >
                      Month-end
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="commission-subhead">
              <strong>SelfieBox commission sheet for:</strong>
              <span>{getCommissionPeriodLabel(commissionDialog.month, selectedWorkspaceYear, commissionDialog.period, Boolean(currentCommissionAttendantRecord?.isFullTimeEmployee))}</span>
              <span>Attendant: {commissionDialog.attendant || '-'}</span>
              <span className="commission-subhead-spacer" aria-hidden="true" />
              {currentUser?.role === 'admin' ? (
                <button
                  className="commission-link-action"
                  type="button"
                  onClick={openCommissionRatesModal}
                >
                  Commision rates
                </button>
              ) : null}
              <button
                className="commission-link-action"
                type="button"
                onClick={() => {
                  if (!commissionDialog.attendant) {
                    openNotice('Please choose an attendant first.');
                    return;
                  }
                  setShowCommissionSnapshotsModal(true);
                }}
              >
                Saved PDF's
              </button>
            </div>
            <div className="commission-table-wrap">
              <div className="commission-table commission-table-header">
                <span>Event</span>
                <span>Date</span>
                <span>Times</span>
                <span>Hrs</span>
                <span>Comm</span>
                <span>Car</span>
                <span>KM</span>
                <span>Travel</span>
                <span>Note</span>
              </div>
              {commissionRows.length ? (
                commissionRows.map((row) => (
                  <div className="commission-table commission-table-row" key={row.id}>
                    <div className="commission-event-cell" title={[row.eventLabel, row.addressLabel].filter(Boolean).join(' - ')}>
                      <strong>{row.eventLabel}</strong>
                      <small>{row.addressLabel || 'No address set'}</small>
                    </div>
                    <span>{formatDateDisplay(row.date || '') || '-'}</span>
                    <span title={row.hours}>{row.times || row.hours}</span>
                    <input
                      className="text-input commission-input"
                      inputMode="decimal"
                      value={row.hoursPayable}
                      onChange={(event) => updateCommissionOverride(row.id, 'hoursPayable', event.target.value)}
                    />
                    <div className="commission-currency-field">
                      <span>R</span>
                      <input
                        className="text-input commission-input"
                        inputMode="numeric"
                        value={row.amount}
                        onChange={(event) => updateCommissionOverride(row.id, 'amount', event.target.value)}
                      />
                    </div>
                    <div className="commission-currency-field">
                      <span>R</span>
                      <input
                        className="text-input commission-input"
                        inputMode="numeric"
                        value={row.car}
                        onChange={(event) => updateCommissionOverride(row.id, 'car', event.target.value)}
                      />
                    </div>
                    <div className="commission-km-field">
                      <input
                        className="text-input commission-input"
                        inputMode="numeric"
                        value={row.km}
                        onChange={(event) => updateCommissionOverride(row.id, 'km', event.target.value)}
                      />
                      <button
                        className="commission-km-auto-button"
                        type="button"
                        onClick={() => autoCalculateCommissionKm(row)}
                        title={row.canAutoCalculateKm ? `Auto-calculate from ${branchFullNames[row.routeBranchKey] || row.routeBranchKey}` : 'Branch address or event location not available yet'}
                      >
                        Auto
                      </button>
                    </div>
                    <div className="commission-currency-value">
                      <span>R</span>
                      <strong>{(Number(row.travel) || 0).toLocaleString('en-ZA')}</strong>
                    </div>
                    <input
                      className="text-input commission-input"
                      value={row.note}
                      onChange={(event) => updateCommissionOverride(row.id, 'note', event.target.value)}
                    />
                  </div>
                ))
              ) : (
                <div className="empty-month">No commission rows for this selection.</div>
              )}
            </div>
            <div className="commission-summary">
              <div className="commission-summary-grid">
                <div>
                  <span>Commission</span>
                  <strong>{currencyFormatter.format(commissionTotals.amount)}</strong>
                </div>
                <div>
                  <span>Vehicle compensation</span>
                  <strong>{currencyFormatter.format(commissionTotals.car)}</strong>
                </div>
                <div>
                  <span>Travel Compensation</span>
                  <strong>{currencyFormatter.format(commissionTotals.travel)}</strong>
                </div>
                <div>
                  <span>Total</span>
                  <strong>{currencyFormatter.format(commissionTotals.grand)}</strong>
                </div>
              </div>
            </div>
            <div className="modal-actions commission-footer-actions">
              <button className="ghost-button" type="button" onClick={closeCommissionDialog}>
                Close
              </button>
              <button
                className="ghost-button commission-summary-button"
                type="button"
                onClick={() => setShowCommissionSummaryModal(true)}
              >
                Summary
              </button>
              <button className="primary-button" type="button" onClick={() => void exportCommissionSheet()}>
                Export to PDF
              </button>
              <span className="commission-footer-spacer" aria-hidden="true" />
              <button
                className="commission-link-action"
                type="button"
                onClick={() => setShowCommissionSummarySnapshotsModal(true)}
              >
                Saved PDF's Summary
              </button>
            </div>
          </div>
        </ModalShell>
      ) : null}
      {showCommissionRatesModal ? (
        <ModalShell title="Commision rates" onClose={() => setShowCommissionRatesModal(false)} closeOnScrimClick={false}>
          <div className="simple-stack">
            <div className="commission-rates-grid">
              <label>
                <span>2 hours and less</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.twoHours}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, twoHours: event.target.value }))}
                />
              </label>
              <label>
                <span>3 hours</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.threeHours}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, threeHours: event.target.value }))}
                />
              </label>
              <label>
                <span>4 hours</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.fourHours}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, fourHours: event.target.value }))}
                />
              </label>
              <label>
                <span>5 hours</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.fiveHours}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, fiveHours: event.target.value }))}
                />
              </label>
              <label>
                <span>6 hours and more</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.sixPlusHours}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, sixPlusHours: event.target.value }))}
                />
              </label>
              <label>
                <span>Rate P/KM</span>
                <input
                  className="text-input"
                  inputMode="decimal"
                  value={commissionRatesForm.perKmRate}
                  onChange={(event) => setCommissionRatesForm((current) => ({ ...current, perKmRate: event.target.value }))}
                />
              </label>
            </div>
            <div className="modal-actions">
              <button className="ghost-button" type="button" onClick={() => setShowCommissionRatesModal(false)}>
                Cancel
              </button>
              <button className="primary-button" type="button" onClick={() => void saveCommissionRates()}>
                Save
              </button>
            </div>
          </div>
        </ModalShell>
      ) : null}
      {showCommissionSnapshotsModal ? (
        <ModalShell
          title={`Saved PDF's - ${commissionDialog.attendant || '-'}`}
          onClose={() => setShowCommissionSnapshotsModal(false)}
          panelClassName="commission-snapshots-modal-panel"
        >
          <div className="commission-snapshot-list">
            {commissionSnapshots === undefined ? (
              <div className="empty-month">Loading saved PDFs...</div>
            ) : commissionSnapshots.length ? (
              commissionSnapshots.map((snapshot) => (
                <article className="commission-snapshot-item" key={snapshot.id}>
                  <a className="commission-snapshot-link" href={snapshot.url} target="_blank" rel="noreferrer">
                    {snapshot.fileName}
                  </a>
                  <small className="commission-snapshot-log">
                    Created {formatSouthAfricaTimestamp(snapshot.createdAt)}
                    {snapshot.createdByLabel ? ` by ${snapshot.createdByLabel}` : ''}
                  </small>
                </article>
              ))
            ) : (
              <div className="empty-month">No saved PDFs for this attendant this month yet.</div>
            )}
          </div>
          <div className="modal-actions">
            <button className="primary-button" type="button" onClick={() => setShowCommissionSnapshotsModal(false)}>
              Close
            </button>
          </div>
        </ModalShell>
      ) : null}
      {showCommissionSummaryModal ? (
        <ModalShell title={`Commission summary - ${commissionDialog.month} ${selectedWorkspaceYear}`} onClose={() => setShowCommissionSummaryModal(false)} panelClassName="commission-snapshots-modal-panel">
          <div className="commission-periods commission-summary-periods">
            <button
              className={["ghost-button", commissionDialog.period === 'all' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'all' }))}
            >
              Whole Month
            </button>
            <button
              className={["ghost-button", commissionDialog.period === 'firstHalf' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'firstHalf' }))}
            >
              15th
            </button>
            <button
              className={["ghost-button", commissionDialog.period === 'secondHalf' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'secondHalf' }))}
            >
              Month-end
            </button>
          </div>
          <div className="commission-snapshot-list">
            {commissionSummaryRows.length ? (
              commissionSummaryRows.map((row) => (
                <article className="commission-snapshot-item" key={row.attendant}>
                  <strong>{attendantDisplayNameMap[row.attendant] || row.attendant}</strong>
                  <small className="commission-snapshot-log">{currencyFormatter.format(row.total)}</small>
                </article>
              ))
            ) : (
              <div className="empty-month">No commission totals for this period yet.</div>
            )}
          </div>
          <div className="modal-actions">
            <button className="ghost-button" type="button" onClick={() => setShowCommissionSummaryModal(false)}>
              Close
            </button>
            <button className="primary-button" type="button" onClick={() => void exportCommissionSummaryReport()}>
              Export to PDF
            </button>
          </div>
        </ModalShell>
      ) : null}
      {showCommissionSummarySnapshotsModal ? (
        <ModalShell title="Saved PDF's Summary" onClose={() => setShowCommissionSummarySnapshotsModal(false)} panelClassName="commission-snapshots-modal-panel">
          <div className="commission-periods commission-summary-periods">
            <button
              className={["ghost-button", commissionDialog.period === 'all' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'all' }))}
            >
              Whole Month
            </button>
            <button
              className={["ghost-button", commissionDialog.period === 'firstHalf' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'firstHalf' }))}
            >
              15th
            </button>
            <button
              className={["ghost-button", commissionDialog.period === 'secondHalf' ? 'is-active' : ''].join(' ').trim()}
              type="button"
              onClick={() => setCommissionDialog((current) => ({ ...current, period: 'secondHalf' }))}
            >
              Month-end
            </button>
          </div>
          <div className="commission-snapshot-list">
            {commissionSummarySnapshots === undefined ? (
              <div className="empty-month">Loading saved summary PDFs...</div>
            ) : commissionSummarySnapshots.length ? (
              commissionSummarySnapshots.map((snapshot) => (
                <article className="commission-snapshot-item" key={snapshot.id}>
                  <a className="commission-snapshot-link" href={snapshot.url} target="_blank" rel="noreferrer">{snapshot.fileName}</a>
                  <small className="commission-snapshot-log">Created {formatSouthAfricaTimestamp(snapshot.createdAt)}{snapshot.createdByLabel ? ` by ${snapshot.createdByLabel}` : ''}</small>
                </article>
              ))
            ) : (
              <div className="empty-month">No saved summary PDFs for this period yet.</div>
            )}
          </div>
          <div className="modal-actions">
            <button className="primary-button" type="button" onClick={() => setShowCommissionSummarySnapshotsModal(false)}>
              Close
            </button>
          </div>
        </ModalShell>
      ) : null}
      {logisticsDialog.isOpen ? (
        <ModalShell title={`Logistics Manager - ${logisticsDialog.month} ${selectedWorkspaceYear}`} onClose={() => { void closeLogisticsDialog(); }} panelClassName="logistics-modal-panel">
          <div className="logistics-sheet">
            <div className="logistics-toolbar">
              <div className="logistics-day-nav">
                <button className="ghost-button" type="button" onClick={() => changeLogisticsDay(-1)}>
                  Previous day
                </button>
                <input
                  className="text-input logistics-date-input"
                  type="date"
                  value={logisticsDialog.selectedDate}
                  onChange={(event) => setLogisticsDialog((current) => ({ ...current, selectedDate: event.target.value }))}
                />
                <strong>{formatDateDisplay(logisticsDialog.selectedDate) || '-'}</strong>
                <button className="ghost-button" type="button" onClick={() => changeLogisticsDay(1)}>
                  Next day
                </button>
              </div>
            </div>
            <div className="logistics-branch-strip">
              {branchOptions.map((option) => (
                <label className="profile-branch-option" key={option.abbreviation}>
                  <input
                    type="checkbox"
                    checked={(logisticsDialog.selectedBranches || []).includes(option.abbreviation)}
                    onChange={() => setLogisticsDialog((current) => ({
                      ...current,
                      selectedBranches: (current.selectedBranches || []).includes(option.abbreviation)
                        ? (current.selectedBranches || []).filter((item) => item !== option.abbreviation)
                        : [...(current.selectedBranches || []), option.abbreviation],
                    }))}
                  />
                  <span className="profile-branch-chip" style={branchStyles[option.abbreviation] || undefined}>{option.abbreviation}</span>
                </label>
              ))}
            </div>
            <div className="logistics-scale-wrap">
              <div className="logistics-scale-spacer" />
              <div className="logistics-scale">
                {Array.from({ length: 24 }, (_, hour) => (
                  <span key={hour}>{String(hour).padStart(2, '0')}:00</span>
                ))}
              </div>
            </div>
            <div className="logistics-rows">
              {logisticsRows.length ? (
                logisticsRows.map((row) => (
                  <div
                    className={["logistics-row", draggedLogisticsRowId === row.id ? 'is-dragging-logistics' : '', dragOverLogisticsRowId === row.id ? 'is-drag-over-logistics' : ''].join(' ').trim()}
                    key={row.id}
                    draggable
                    onDragStart={() => {
                      setDraggedLogisticsRowId(row.id);
                      setDragOverLogisticsRowId(row.id);
                    }}
                    onDragOver={(event) => {
                      event.preventDefault();
                      if (dragOverLogisticsRowId !== row.id) {
                        setDragOverLogisticsRowId(row.id);
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      handleLogisticsRowDrop(row.id);
                    }}
                    onDragEnd={() => {
                      setDraggedLogisticsRowId('');
                      setDragOverLogisticsRowId('');
                    }}
                  >
                    <div className="logistics-event-card">
                      <div className="logistics-event-copy">
                        <strong title={row.clientName}>{row.clientName}</strong>
                        <span title={[row.eventName || 'No event name', row.addressLabel || 'No address set'].join(' - ')}>{row.eventName || 'No event name'} - {row.addressLabel || 'No address set'}</span>
                        <small title={`${row.productLabel} | ${row.attendantLabel}`}>
                          <span style={{ color: row.productColor }}>{row.productLabel}</span>
                          {' | '}
                          <span className="logistics-attendant-line">{row.attendantLabel}</span>
                        </small>
                      </div>
                    </div>
                    <div className="logistics-timeline" title={row.timelineLabel}>
                      {row.timeRange ? (
                        <>
                          <div
                            className="logistics-bar logistics-setup-bar"
                            style={{ left: row.setupLeft, width: row.setupWidth, background: row.color, color: row.textColor }}
                          >
                            <span>Setup</span>
                          </div>
                          <div
                            className="logistics-bar"
                            style={{ left: row.barLeft, width: row.barWidth, background: row.color, color: row.textColor }}
                          >
                            <span>{row.timelineLabel}</span>
                          </div>
                        </>
                      ) : (
                        <div className="logistics-bar logistics-bar-empty">
                          <span>No time set</span>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <div className="empty-month">No events for this day yet.</div>
              )}
            </div>
            <div className="modal-actions">
              <button className="ghost-button" type="button" onClick={() => { void closeLogisticsDialog(); }}>
                Close
              </button>
            </div>
          </div>
        </ModalShell>
      ) : null}
      {exportDialog.isOpen ? <ModalShell title={exportDialog.title} onClose={() => setExportDialog({ isOpen: false, title: '', filename: '', scope: 'workspace', sheets: [], selectedKeys: [] })}><div className="simple-stack export-dialog"><p>Select the columns to include in this export.</p><div className="export-column-grid">{visibleColumns.map((column) => <label className="export-column-option" key={column.key}><input type="checkbox" checked={exportDialog.selectedKeys.includes(column.key)} onChange={() => toggleExportColumn(column.key)} /><span>{displayColumnLabel(column)}</span></label>)}</div><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setExportDialog((current) => ({ ...current, selectedKeys: visibleColumns.map((column) => column.key) }))}>Select all</button><button className="ghost-button" type="button" onClick={() => setExportDialog({ isOpen: false, title: '', filename: '', scope: 'workspace', sheets: [], selectedKeys: [] })}>Cancel</button><button className="primary-button" type="button" onClick={runExport}>Export</button></div></div></ModalShell> : null}
        {branchManagerOpen ? (
          <ModalShell title="Manage branch items" onClose={() => setBranchManagerOpen(false)} closeOnScrimClick={false} panelClassName="branch-manager-modal-panel">
            <div className="branch-manager compact-branch-manager">
              <div className="branch-manager-form compact-branch-manager-form">
                <input className="text-input compact-text-input" placeholder="Full name" value={newBranchFullName} onChange={(event) => setNewBranchFullName(event.target.value)} />
                <input className="text-input compact-text-input" maxLength={7} placeholder="Abbrev." value={newBranchAbbreviation} onChange={(event) => setNewBranchAbbreviation(event.target.value.toUpperCase().slice(0, 7))} />
                <ColorSwatchPicker value={newBranchColor} onChange={setNewBranchColor} className="compact-color-picker" />
                <input className="text-input compact-text-input compact-branch-email-input" inputMode="email" autoComplete="off" placeholder="branch@company.co.za" value={newBranchEmail} onChange={(event) => setNewBranchEmail(event.target.value.toLowerCase())} />
                <LocationInputField
                  value={newBranchAddress}
                  title={newBranchAddress}
                  placeholder="Start typing address"
                  className="text-input compact-text-input compact-branch-address-input"
                  compact
                  onTextChange={(nextValue) => setNewBranchAddress(nextValue)}
                  onPlaceSelect={(place) => {
                    setNewBranchAddress(place.location || '');
                    setNewBranchAddressPlaceId(place.locationPlaceId || '');
                    setNewBranchAddressLat(typeof place.locationLat === 'number' ? place.locationLat : null);
                    setNewBranchAddressLng(typeof place.locationLng === 'number' ? place.locationLng : null);
                  }}
                />
                <button className="primary-button compact-manager-button" type="button" onClick={addBranchOption}>Add</button>
              </div>
              <div className="branch-preview-list is-editor">
                {branchOptions.map((option) => (
                  <div className="branch-editor-row compact-branch-editor-row" key={option.optionKey || option.abbreviation}>
                    <input className="text-input compact-text-input compact-name-input" value={branchDrafts[option.abbreviation]?.fullName ?? option.fullName} onChange={(event) => updateBranchDraft(option.abbreviation, 'fullName', event.target.value)} />
                    <input className="text-input compact-text-input" maxLength={7} value={branchDrafts[option.abbreviation]?.abbreviation ?? option.abbreviation} onChange={(event) => updateBranchDraft(option.abbreviation, 'abbreviation', event.target.value)} />
                    <ColorSwatchPicker value={branchDrafts[option.abbreviation]?.color ?? option.color} onChange={(value) => updateBranchDraft(option.abbreviation, 'color', value)} className="compact-color-picker" />
                    <input className="text-input compact-text-input compact-branch-email-input" inputMode="email" autoComplete="off" placeholder="branch@company.co.za" value={branchDrafts[option.abbreviation]?.email ?? option.email ?? ''} onChange={(event) => updateBranchDraft(option.abbreviation, 'email', event.target.value.toLowerCase())} />
                    <LocationInputField
                      value={branchDrafts[option.abbreviation]?.address ?? option.address ?? ''}
                      title={branchDrafts[option.abbreviation]?.address ?? option.address ?? ''}
                      placeholder="Start typing address"
                      className="text-input compact-text-input compact-branch-address-input"
                      compact
                      onTextChange={(nextValue) => updateBranchDraft(option.abbreviation, 'address', nextValue)}
                      onPlaceSelect={(place) => {
                        updateBranchDraft(option.abbreviation, 'address', place.location || '');
                        updateBranchDraft(option.abbreviation, 'addressPlaceId', place.locationPlaceId || '');
                        updateBranchDraft(option.abbreviation, 'addressLat', typeof place.locationLat === 'number' ? place.locationLat : null);
                        updateBranchDraft(option.abbreviation, 'addressLng', typeof place.locationLng === 'number' ? place.locationLng : null);
                      }}
                    />
                    <div className="manager-action-group">
                      <button className="ghost-button compact-manager-button" type="button" onClick={() => saveBranchOption(option.abbreviation)}>Save</button>
                      <button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteBranchOption(option.abbreviation)}>Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </ModalShell>
        ) : null}
      {branchEditorEventId && selectedBranchEvent ? <ModalShell title="Select branch" onClose={() => setBranchEditorEventId(null)}><div className="branch-manager"><div className="branch-selector-list">{branchOptions.map((option) => <button className={["branch-selector-item", selectedBranchEvent.branch.includes(option.abbreviation) ? "is-selected" : ""].join(" ").trim()} key={option.optionKey || option.abbreviation} type="button" title={option.fullName} onClick={() => toggleBranchOnEvent(selectedBranchEvent.id, option.abbreviation)}><span className="branch-color-chip" style={{ background: option.color, color: getContrastColor(option.color) }}>{option.abbreviation}</span></button>)}</div><div className="modal-actions"><button className="primary-button" type="button" onClick={() => setBranchEditorEventId(null)}>Done</button></div></div></ModalShell> : null}
        {productManagerOpen ? <ModalShell title="Manage product items" onClose={() => setProductManagerOpen(false)} closeOnScrimClick={false}><div className="branch-manager compact-branch-manager"><div className="branch-manager-form compact-product-manager-form"><input className="text-input compact-text-input" placeholder="Full name" value={newProductFullName} onChange={(event) => { const value = event.target.value; setNewProductFullName(value); setNewProductAbbreviation((current) => (current ? current : abbreviateLabel(value))); }} /><input className="text-input compact-text-input" maxLength={7} placeholder="Abbrev." value={newProductAbbreviation || abbreviateLabel(newProductFullName)} onChange={(event) => setNewProductAbbreviation(event.target.value.toUpperCase().slice(0, 7))} /><ColorSwatchPicker value={newProductColor} onChange={setNewProductColor} className="compact-color-picker" /><button className="primary-button compact-manager-button" type="button" onClick={addProductOption}>Add</button></div><div className="branch-preview-list is-editor">{productOptions.map((option) => <div className="branch-editor-row compact-product-editor-row" key={option.optionKey || option.abbreviation}><input className="text-input compact-text-input compact-name-input" value={productDrafts[option.optionKey || option.abbreviation]?.fullName ?? option.fullName} onChange={(event) => updateProductDraft(option.optionKey || option.abbreviation, 'fullName', event.target.value)} /><input className="text-input compact-text-input" maxLength={7} value={productDrafts[option.optionKey || option.abbreviation]?.abbreviation ?? option.abbreviation} onChange={(event) => updateProductDraft(option.optionKey || option.abbreviation, 'abbreviation', event.target.value)} /><ColorSwatchPicker value={productDrafts[option.optionKey || option.abbreviation]?.color ?? option.color} onChange={(value) => updateProductDraft(option.optionKey || option.abbreviation, 'color', value)} className="compact-color-picker" /><span className="branch-color-chip compact-branch-color-chip" style={{ background: productDrafts[option.optionKey || option.abbreviation]?.color ?? option.color, color: getContrastColor(productDrafts[option.optionKey || option.abbreviation]?.color ?? option.color) }} title={productDrafts[option.optionKey || option.abbreviation]?.fullName ?? option.fullName}>{productDrafts[option.optionKey || option.abbreviation]?.abbreviation ?? option.abbreviation}</span><div className="manager-action-group"><button className="ghost-button compact-manager-button" type="button" onClick={() => saveProductOption(option.optionKey || option.abbreviation)}>Save</button><button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteProductOption(option.optionKey || option.abbreviation)}>Delete</button></div></div>)}</div></div></ModalShell> : null}
      {productEditorEventId && selectedProductEvent ? <ModalShell title="Select product" onClose={() => setProductEditorEventId(null)}><div className="branch-manager"><div className="branch-selector-list product-selector-list">{productOptions.map((option) => { const isSelected = selectedProductEvent.products.includes(option.abbreviation); const qty = selectedProductEvent.productQuantities?.[option.abbreviation] || 1; return <div className="product-selector-item" key={option.optionKey || option.abbreviation}><button className={["branch-selector-item", isSelected ? "is-selected" : ""].join(" ").trim()} type="button" title={option.fullName} onClick={() => toggleProductOnEvent(selectedProductEvent.id, option.abbreviation)}><span className="branch-color-chip" style={{ background: option.color, color: getContrastColor(option.color) }}>{option.fullName}</span></button>{isSelected ? <div className="qty-stepper"><button type="button" className="qty-stepper-btn" disabled={qty <= 1} onClick={(event) => { event.stopPropagation(); setProductQuantity(selectedProductEvent.id, option.abbreviation, qty - 1); }} aria-label={`Decrease ${option.fullName} quantity`}>-</button><span className="qty-stepper-value">{qty}</span><button type="button" className="qty-stepper-btn" disabled={qty >= 9} onClick={(event) => { event.stopPropagation(); setProductQuantity(selectedProductEvent.id, option.abbreviation, qty + 1); }} aria-label={`Increase ${option.fullName} quantity`}>+</button></div> : null}</div>; })}</div><div className="modal-actions"><button className="primary-button" type="button" onClick={() => setProductEditorEventId(null)}>Done</button></div></div></ModalShell> : null}
      {statusManagerOpen ? <ModalShell title="Manage status items" onClose={() => setStatusManagerOpen(false)} closeOnScrimClick={false}><div className="branch-manager compact-branch-manager"><div className="branch-manager-form compact-status-manager-form"><input className="text-input compact-text-input" maxLength={15} placeholder="Status name" value={newStatusName} onChange={(event) => setNewStatusName(event.target.value.slice(0, 15))} /><ColorSwatchPicker value={newStatusColor} onChange={setNewStatusColor} className="compact-color-picker" /><button className="primary-button compact-manager-button" type="button" onClick={addStatusOption}>Add</button></div><div className="branch-preview-list is-editor">{statusOptions.map((option) => <div className="branch-editor-row compact-status-editor-row" key={option.name}><input className="text-input compact-text-input" maxLength={15} value={statusDrafts[option.name]?.name ?? option.name} onChange={(event) => updateStatusDraft(option.name, 'name', event.target.value)} /><ColorSwatchPicker value={statusDrafts[option.name]?.color ?? option.color} onChange={(value) => updateStatusDraft(option.name, 'color', value)} className="compact-color-picker" /><span className="branch-color-chip compact-branch-color-chip" style={{ background: statusDrafts[option.name]?.color ?? option.color, color: getContrastColor(statusDrafts[option.name]?.color ?? option.color) }}>{statusDrafts[option.name]?.name ?? option.name}</span><button className="ghost-button compact-manager-button" type="button" onClick={() => saveStatusOption(option.name)}>Save</button><button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteStatusOption(option.name)}>Delete</button></div>)}</div></div></ModalShell> : null}
      {statusEditorEventId && selectedStatusEvent ? <ModalShell title="Select status" onClose={() => setStatusEditorEventId(null)}><div className="branch-manager"><div className="branch-selector-list">{statusOptions.map((option) => <button className={["branch-selector-item", selectedStatusEvent.status === option.name ? "is-selected" : ""].join(" ").trim()} key={option.name} type="button" onClick={() => selectStatusOnEvent(selectedStatusEvent.id, option.name)}><span className="branch-color-chip" style={{ background: option.color, color: getContrastColor(option.color) }}>{option.name}</span></button>)}</div></div></ModalShell> : null}
      {managedSingleManagerKey ? <ModalShell title={`Manage ${columnTitle(managedSingleManagerKey)} items`} onClose={() => setManagedSingleManagerKey('')} closeOnScrimClick={false}><div className="branch-manager compact-branch-manager"><div className="branch-manager-form compact-status-manager-form"><input className="text-input compact-text-input" maxLength={15} placeholder="Name" value={newManagedOptionName} onChange={(event) => setNewManagedOptionName(event.target.value.slice(0, 15))} /><ColorSwatchPicker value={newManagedOptionColor} onChange={setNewManagedOptionColor} className="compact-color-picker" /><button className="primary-button compact-manager-button" type="button" onClick={addManagedSingleOption}>Add</button></div><div className="branch-preview-list is-editor">{(managedSingleOptions[managedSingleManagerKey] || []).map((option) => <div className="branch-editor-row compact-status-editor-row" key={option.name}><input className="text-input compact-text-input" maxLength={15} value={((managedSingleDrafts[managedSingleManagerKey] || {})[option.name]?.name) ?? option.name} onChange={(event) => updateManagedSingleDraft(managedSingleManagerKey, option.name, 'name', event.target.value)} /><ColorSwatchPicker value={((managedSingleDrafts[managedSingleManagerKey] || {})[option.name]?.color) ?? option.color} onChange={(value) => updateManagedSingleDraft(managedSingleManagerKey, option.name, 'color', value)} className="compact-color-picker" /><span className="branch-color-chip compact-branch-color-chip" style={{ background: ((managedSingleDrafts[managedSingleManagerKey] || {})[option.name]?.color) ?? option.color, color: getContrastColor(((managedSingleDrafts[managedSingleManagerKey] || {})[option.name]?.color) ?? option.color) }}>{((managedSingleDrafts[managedSingleManagerKey] || {})[option.name]?.name) ?? option.name}</span><button className="ghost-button compact-manager-button" type="button" onClick={() => saveManagedSingleOption(managedSingleManagerKey, option.name)}>Save</button><button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteManagedSingleOption(managedSingleManagerKey, option.name)}>Delete</button></div>)}</div></div></ModalShell> : null}
      {managedSingleEditor.columnKey && selectedManagedSingleEvent ? <ModalShell title={`Select ${columnTitle(managedSingleEditor.columnKey)}`} onClose={() => setManagedSingleEditor({ columnKey: '', eventId: '' })}><div className="branch-manager"><div className="branch-selector-list">{(managedSingleOptions[managedSingleEditor.columnKey] || []).map((option) => <button className={["branch-selector-item", selectedManagedSingleEvent[managedSingleEditor.columnKey] === option.name ? "is-selected" : ""].join(" ").trim()} key={option.name} type="button" onClick={() => selectManagedSingleValue(managedSingleEditor.columnKey, selectedManagedSingleEvent.id, option.name)}><span className="branch-color-chip" style={{ background: option.color, color: getContrastColor(option.color) }}>{option.name}</span></button>)}</div></div></ModalShell> : null}{customOptionManagerKey ? <ModalShell title={`Manage ${displayColumnLabel(customColumns.find((column) => column.key === customOptionManagerKey) || { label: customOptionManagerKey, isCustom: true })} items`} onClose={() => setCustomOptionManagerKey('')} closeOnScrimClick={false}><div className="branch-manager compact-branch-manager"><div className="branch-manager-form compact-status-manager-form"><input className="text-input compact-text-input" maxLength={40} placeholder="Name" value={newCustomOptionName} onChange={(event) => setNewCustomOptionName(event.target.value.slice(0, 40))} /><ColorSwatchPicker value={newCustomOptionColor} onChange={setNewCustomOptionColor} className="compact-color-picker" /><button className="primary-button compact-manager-button" type="button" onClick={addCustomOption}>Add</button></div><div className="branch-preview-list is-editor">{(customItemOptionsByColumn[customOptionManagerKey] || []).map((option) => <div className="branch-editor-row compact-status-editor-row" key={option.optionKey}><input className="text-input compact-text-input" maxLength={40} value={((customOptionDrafts[customOptionManagerKey] || {})[option.optionKey]?.name) ?? option.name} onChange={(event) => updateCustomOptionDraft(customOptionManagerKey, option.optionKey, 'name', event.target.value)} /><ColorSwatchPicker value={((customOptionDrafts[customOptionManagerKey] || {})[option.optionKey]?.color) ?? option.color} onChange={(value) => updateCustomOptionDraft(customOptionManagerKey, option.optionKey, 'color', value)} className="compact-color-picker" /><span className="branch-color-chip compact-branch-color-chip" style={{ background: ((customOptionDrafts[customOptionManagerKey] || {})[option.optionKey]?.color) ?? option.color, color: getContrastColor(((customOptionDrafts[customOptionManagerKey] || {})[option.optionKey]?.color) ?? option.color) }}>{((customOptionDrafts[customOptionManagerKey] || {})[option.optionKey]?.name) ?? option.name}</span><button className="ghost-button compact-manager-button" type="button" onClick={() => saveCustomOption(customOptionManagerKey, option.optionKey)}>Save</button><button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteCustomOption(customOptionManagerKey, option.optionKey)}>Delete</button></div>)}</div></div></ModalShell> : null}{customOptionEditor.columnKey && selectedCustomOptionEvent ? <ModalShell title={`Select ${displayColumnLabel(customColumns.find((column) => column.key === customOptionEditor.columnKey) || { label: customOptionEditor.columnKey, isCustom: true })}`} onClose={() => setCustomOptionEditor({ columnKey: '', eventId: '' })}><div className="branch-manager"><div className="branch-selector-list">{(customItemOptionsByColumn[customOptionEditor.columnKey] || []).map((option) => <button className={["branch-selector-item", customColumns.find((column) => column.key === customOptionEditor.columnKey)?.type === 'multiItem' ? (((selectedCustomOptionEvent.customFields || {})[customOptionEditor.columnKey] || []).includes(option.name) ? "is-selected" : "") : (((selectedCustomOptionEvent.customFields || {})[customOptionEditor.columnKey] === option.name) ? "is-selected" : "")].join(" ").trim()} key={option.optionKey} type="button" onClick={() => customColumns.find((column) => column.key === customOptionEditor.columnKey)?.type === 'multiItem' ? toggleCustomMultiValue(customOptionEditor.columnKey, selectedCustomOptionEvent.id, option.name) : selectCustomSingleValue(customOptionEditor.columnKey, selectedCustomOptionEvent.id, option.name)}><span className="branch-color-chip" style={{ background: option.color, color: getContrastColor(option.color) }}>{option.name}</span></button>)}</div>{customColumns.find((column) => column.key === customOptionEditor.columnKey)?.type === 'multiItem' ? <div className="modal-actions"><button className="primary-button" type="button" onClick={() => setCustomOptionEditor({ columnKey: '', eventId: '' })}>Done</button></div> : null}</div></ModalShell> : null}
      {attendantManagerOpen ? <ModalShell title="Manage attendant items" onClose={() => setAttendantManagerOpen(false)} closeOnScrimClick={false} panelClassName="branch-manager-modal-panel"><div className="branch-manager compact-branch-manager"><div className="branch-manager-form compact-attendant-manager-form"><input className="text-input compact-text-input" maxLength={100} placeholder="Full name" value={newAttendantName} onChange={(event) => setNewAttendantName(event.target.value.slice(0, 100))} /><select value={newAttendantBranch} onChange={(event) => setNewAttendantBranch(event.target.value)}><option value="">Branch</option>{branchOptions.map((option) => <option key={option.abbreviation} value={option.abbreviation}>{option.abbreviation}</option>)}</select><button className="primary-button compact-manager-button" type="button" onClick={addAttendantOption}>Add</button></div><input ref={attendantFileInputRef} type="file" style={{ display: 'none' }} onChange={handleAttendantFileSelection} /><div className="branch-preview-list is-editor">{attendantOptions.map((option) => { const draft = attendantDrafts[option.fullName] || option; const detailsOpen = attendantExpandedKey === option.fullName; const attendantFiles = detailsOpen ? (attendantManagerFiles || []) : []; return <div className="attendant-details-card" key={option.fullName}><div className="branch-editor-row compact-attendant-editor-row"><input className="text-input compact-text-input" maxLength={100} value={draft.fullName ?? option.fullName} onChange={(event) => updateAttendantDraft(option.fullName, 'fullName', event.target.value)} /><select value={draft.branchKey ?? option.branchKey ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'branchKey', event.target.value)}><option value="">Branch</option>{branchOptions.map((branchOption) => <option key={branchOption.abbreviation} value={branchOption.abbreviation}>{branchOption.abbreviation}</option>)}</select><span className="attendant-preview-chip" style={attendantStyles[option.fullName] || branchStyles[draft.branchKey ?? option.branchKey ?? ''] || undefined} title={draft.displayName ?? draft.fullName ?? option.fullName}>{truncateName(draft.displayName ?? draft.fullName ?? option.fullName)}</span><div className="manager-action-group"><button className="ghost-button compact-manager-button" type="button" onClick={() => setAttendantExpandedKey((current) => current === option.fullName ? '' : option.fullName)}>Additional details</button><button className="ghost-button compact-manager-button" type="button" onClick={() => saveAttendantOption(option.fullName)}>Save</button><button className="branch-delete-button compact-manager-button" type="button" onClick={() => deleteAttendantOption(option.fullName)}>Delete</button></div></div>{detailsOpen ? <div className="attendant-details-grid"><label><span>Display name</span><input className="text-input" value={draft.displayName ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'displayName', event.target.value)} /></label><label><span>First name</span><input className="text-input" value={draft.firstName ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'firstName', event.target.value)} /></label><label><span>Last name</span><input className="text-input" value={draft.lastName ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'lastName', event.target.value)} /></label><label><span>Cell number</span><input className="text-input" value={draft.cellNumber ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'cellNumber', event.target.value)} /></label><label className="full-span"><span>Address</span><input className="text-input" value={draft.address ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'address', event.target.value)} /></label><label><span>Vehicle make</span><input className="text-input" value={draft.vehicleMake ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'vehicleMake', event.target.value)} /></label><label><span>Vehicle colour</span><input className="text-input" value={draft.vehicleColor ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'vehicleColor', event.target.value)} /></label><label><span>Number plate</span><input className="text-input" value={draft.vehicleNumberPlate ?? ''} onChange={(event) => updateAttendantDraft(option.fullName, 'vehicleNumberPlate', event.target.value)} /></label><label className="full-span attendant-checkbox-row"><input type="checkbox" checked={Boolean(draft.isFullTimeEmployee)} onChange={(event) => updateAttendantDraft(option.fullName, 'isFullTimeEmployee', event.target.checked)} /><span>Full-time employee</span></label><div className="full-span attendant-files-panel"><div className="attendant-files-toolbar"><strong>Files</strong><div className="manager-action-group"><button className="ghost-button compact-manager-button" type="button" onClick={() => openAttendantFilePicker('Attendant agreement')}>Agreement</button><button className="ghost-button compact-manager-button" type="button" onClick={() => openAttendantFilePicker('ID')}>ID</button><button className="ghost-button compact-manager-button" type="button" onClick={() => openAttendantFilePicker('License')}>License</button></div></div><div className="attendant-file-list">{attendantFiles.length ? attendantFiles.map((file) => <div className="attendant-file-row" key={file.id}><div><strong>{file.fileCategory}</strong><span>{file.url ? <a href={file.url} target="_blank" rel="noreferrer">{file.name}</a> : file.name}</span><small>{file.uploadedAt}</small></div><button className="branch-delete-button compact-manager-button" type="button" onClick={() => void deleteAttendantFile(file.id)}>Delete</button></div>) : <div className="empty-month">No files uploaded for this attendant yet.</div>}</div></div></div> : null}</div>; })}</div></div></ModalShell> : null}
      {attendantEditorEventId && selectedAttendantEvent ? <ModalShell title="Select attendant/s" onClose={() => setAttendantEditorEventId('')}><div className="branch-manager"><div className="branch-selector-list">{selectableAttendantOptionsForEvent.map((option) => { const isSelected = (selectedAttendantEvent.attendants || []).includes(option.fullName); const optionBranchKey = option.branchKey || ''; const displayName = option.displayName || option.fullName; const canManageOption = !hasUserAttendantBranchRestrictions || (optionBranchKey && currentUserAssignedBranches.includes(optionBranchKey)); return <button className={["branch-selector-item", isSelected ? "is-selected" : "", !canManageOption ? "is-disabled" : ""].join(" ").trim()} key={option.fullName} type="button" title={canManageOption ? displayName : `${displayName} (${branchFullNames[optionBranchKey] || optionBranchKey || 'Restricted'})`} onClick={() => toggleAttendantOnEvent(selectedAttendantEvent.id, option.fullName)} disabled={!canManageOption}><span className="attendant-selector-name" style={attendantStyles[option.fullName] || undefined}>{truncateName(displayName)}</span></button>; })}</div><div className="modal-actions"><button className="primary-button" type="button" onClick={() => setAttendantEditorEventId('')}>Done</button></div></div></ModalShell> : null}
        {showAddColumnModal ? <ModalShell title="Add new column" onClose={() => setShowAddColumnModal(false)} closeOnScrimClick={false}><form className="simple-stack" onSubmit={handleAddCustomColumn}><label><span>Column name</span><input className="text-input" value={newColumnName} onChange={(event) => setNewColumnName(event.target.value)} autoFocus /></label><label><span>Column type</span><select value={newColumnType} onChange={(event) => setNewColumnType(event.target.value)}>{CUSTOM_COLUMN_TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setShowAddColumnModal(false)}>Cancel</button><button className="primary-button" type="submit">Add column</button></div></form></ModalShell> : null}{showAddModal ? <ModalShell title="Add new event" onClose={() => setShowAddModal(false)} closeOnScrimClick={false}><form className="modal-form" onSubmit={handleAddEvent}>{renderEventFields(eventForm, setEventForm, branchAbbreviations, branchFullNames, productAbbreviations, productFullNames, statusNames, getManagedOptionNames(managedSingleOptions, 'paymentStatus'), getManagedOptionNames(managedSingleOptions, 'accounts'), getManagedOptionNames(managedSingleOptions, 'vinyl'), branchScopedAttendantOptions, openLocationPreview, mainNameSuggestions, hoursSuggestions)}<div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setShowAddModal(false)}>Cancel</button><button className="primary-button" type="submit">Save event</button></div></form></ModalShell> : null}
      {showProfileModal ? <ModalShell title="Profile" onClose={() => setShowProfileModal(false)} hideCloseButton><div className="profile-modal"><section className="profile-hero"><div className="profile-avatar-shell">{profileForm.profilePic ? <img className="profile-avatar-image" src={profileForm.profilePic} alt="Profile" /> : <div className="profile-avatar-fallback">{`${profileForm.firstName?.[0] || currentUser.firstName?.[0] || ''}${profileForm.surname?.[0] || currentUser.surname?.[0] || ''}`.toUpperCase() || 'SB'}</div>}</div><div className="profile-hero-copy"><strong>{profileForm.firstName || currentUser.firstName} {profileForm.surname || currentUser.surname}</strong><span>{profileForm.designation || currentUser.designation}</span><div className="profile-upload-stack"><label className="profile-upload-button">{profileForm.profilePic ? 'Change profile photo' : 'Upload profile photo'}<input type="file" accept="image/*" onChange={(event) => handleProfileImageChange(event, setProfileForm)} /></label><small>Maximum file size: 1 MB</small></div></div></section><div className="profile-edit-grid"><label><span>Name</span><input className="text-input" value={profileForm.firstName} onChange={(event) => setProfileForm((current) => ({ ...current, firstName: event.target.value }))} /></label><label><span>Surname</span><input className="text-input" value={profileForm.surname} onChange={(event) => setProfileForm((current) => ({ ...current, surname: event.target.value }))} /></label><label className="full-span"><span>Designation</span><input className="text-input" value={profileForm.designation} onChange={(event) => setProfileForm((current) => ({ ...current, designation: event.target.value }))} /></label><label><span>Email</span><input className="text-input locked-input" value={profileForm.email} readOnly /></label><label><span>Role</span><input className="text-input locked-input" value={profileForm.role} readOnly /></label><label className="full-span"><span>Branches</span><div className="profile-branch-list">{(profileForm.assignedBranches || []).length ? (profileForm.assignedBranches || []).map((branchKey) => <span key={branchKey} className="profile-branch-chip" style={branchStyles[branchKey] || undefined}>{branchKey}</span>) : <input className="text-input locked-input" value="All branches" readOnly />}</div></label><label className="full-span"><span>Theme</span><select className="text-input" value={profileForm.theme} onChange={(event) => setProfileForm((current) => ({ ...current, theme: event.target.value === 'dark' ? 'dark' : 'light' }))}><option value="light">Light</option><option value="dark">Dark</option></select></label></div><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => { setShowProfileModal(false); void signOut(); }}>Logout</button><button className="ghost-button" type="button" onClick={() => setShowProfileModal(false)}>Cancel</button><button className="primary-button" type="button" onClick={saveProfile}>Save profile</button></div></div></ModalShell> : null}
      {showUsersModal ? <ModalShell title="Manage users" onClose={() => setShowUsersModal(false)}><div className="users-modal">{users.map((user) => <button className="user-list-card" type="button" key={user.id} onClick={() => openUserEditor(user.id)}><div className="user-list-avatar">{`${user.firstName?.[0] || ''}${user.surname?.[0] || ''}`.toUpperCase() || 'SB'}</div><div className="user-list-copy"><strong>{user.firstName} {user.surname}</strong><span>{user.email}</span></div><div className="user-list-meta"><span className={`role-pill role-${user.role}`}>{formatRole(user.role)}</span><small>{user.isApproved ? 'Approved' : 'Pending'}</small></div></button>)}</div></ModalShell> : null}
      {editingUser ? <ModalShell title="User profile" onClose={() => setEditingUserId('')} hideCloseButton><div className="profile-modal"><section className="profile-hero"><div className="profile-avatar-shell">{managedUserForm.profilePic ? <img className="profile-avatar-image" src={managedUserForm.profilePic} alt="User profile" /> : <div className="profile-avatar-fallback">{`${managedUserForm.firstName?.[0] || editingUser.firstName?.[0] || ''}${managedUserForm.surname?.[0] || editingUser.surname?.[0] || ''}`.toUpperCase() || 'SB'}</div>}</div><div className="profile-hero-copy"><strong>{managedUserForm.firstName || editingUser.firstName} {managedUserForm.surname || editingUser.surname}</strong><span>{managedUserForm.designation || editingUser.designation}</span><div className="profile-upload-stack"><label className="profile-upload-button">{managedUserForm.profilePic ? 'Change profile photo' : 'Upload profile photo'}<input type="file" accept="image/*" onChange={(event) => handleProfileImageChange(event, setManagedUserForm)} /></label><small>Maximum file size: 1 MB</small></div></div></section><div className="profile-edit-grid"><label><span>Name</span><input className="text-input" value={managedUserForm.firstName} onChange={(event) => setManagedUserForm((current) => ({ ...current, firstName: event.target.value }))} /></label><label><span>Surname</span><input className="text-input" value={managedUserForm.surname} onChange={(event) => setManagedUserForm((current) => ({ ...current, surname: event.target.value }))} /></label><label className="full-span"><span>Designation</span><input className="text-input" value={managedUserForm.designation} onChange={(event) => setManagedUserForm((current) => ({ ...current, designation: event.target.value }))} /></label><label className="full-span"><span>Email</span><input className="text-input" value={managedUserForm.email} onChange={(event) => setManagedUserForm((current) => ({ ...current, email: event.target.value }))} /></label><label><span>Role</span><select value={managedUserForm.role} onChange={(event) => setManagedUserForm((current) => ({ ...current, role: event.target.value }))}>{ROLE_OPTIONS.map((role) => <option key={role} value={role}>{formatRole(role)}</option>)}</select></label><label className="approval-toggle"><span>Approve / Activate</span><input type="checkbox" checked={managedUserForm.isApproved} onChange={(event) => setManagedUserForm((current) => ({ ...current, isApproved: event.target.checked }))} /><strong>{managedUserForm.isApproved ? 'Approved' : 'Pending approval'}</strong></label><label className="full-span"><span>Assigned Branches</span><div className="profile-branch-selector">{branchOptions.map((option) => <label key={option.abbreviation} className="profile-branch-option"><input type="checkbox" checked={(managedUserForm.assignedBranches || []).includes(option.abbreviation)} onChange={() => toggleManagedUserBranch(option.abbreviation)} /><span className="profile-branch-chip" style={branchStyles[option.abbreviation] || undefined}>{option.abbreviation}</span></label>)}</div><small>Leave all unchecked to allow all branches.</small></label></div><div className="modal-actions profile-admin-actions"><button className="ghost-button" type="button" onClick={() => setEditingUserId('')}>Cancel</button><button className="branch-delete-button danger-button" type="button" onClick={deleteManagedUser}>Delete user</button><button className="primary-button" type="button" onClick={saveManagedUser}>Save user</button></div></div></ModalShell> : null}
      {showWorkspaceModal ? <div className="modal-scrim" onClick={() => setShowWorkspaceModal(false)}><div className="modal-panel add-year-panel" role="dialog" aria-modal="true" aria-label="Add year" onClick={(event) => event.stopPropagation()}><div className="modal-header"><h3>Add year</h3></div><div className="simple-stack add-year-confirm"><p>Are you sure you want to add {nextWorkspaceYear}?</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setShowWorkspaceModal(false)}>No</button><button className="primary-button" type="button" onClick={handleCreateWorkspace} disabled={creatingWorkspace}>{creatingWorkspace ? 'Adding…' : 'Yes'}</button></div></div></div></div> : null}
      {confirmDialog.isOpen ? <ModalShell title={confirmDialog.title} onClose={() => closeConfirmation(false)}><div className="simple-stack"><p>{confirmDialog.message}</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => closeConfirmation(false)}>Cancel</button><button className={confirmDialog.tone === 'danger' ? 'branch-delete-button danger-button' : 'primary-button'} type="button" onClick={() => closeConfirmation(true)}>{confirmDialog.confirmLabel}</button></div></div></ModalShell> : null}
      {duplicateDialog.isOpen && duplicateSourceEvent ? <ModalShell title="Duplicate event" onClose={closeDuplicateDialog} closeOnScrimClick={duplicateDialog.step === 'reason'} panelClassName={duplicateDialog.step === 'reason' ? '' : 'dup-panel-wide'}>
        <div className="simple-stack">
          <div className="dup-details">
            <strong>{duplicateSourceEvent.name || 'Untitled event'}</strong>{duplicateSourceEvent.eventTitle ? <span> · {duplicateSourceEvent.eventTitle}</span> : null}
            <div className="webstats-muted">{[formatDateDisplay(duplicateSourceEvent.date), (duplicateSourceEvent.branch || []).map((b) => branchFullNames[b] || b).join(', '), duplicateSourceEvent.location, (duplicateSourceEvent.products || []).map((item) => productFullNames[item] || item).join(', '), duplicateSourceEvent.status].filter(Boolean).join(' · ')}</div>
            {duplicateSourceEvent.bookingGroupId ? <div className="webstats-muted">Already part of a linked booking ({groupSizes.get(duplicateSourceEvent.bookingGroupId) || 1} rows on this board).</div> : null}
          </div>
          {duplicateDialog.step === 'reason' ? <>
            <p><strong>Why are you duplicating?</strong></p>
            <div className="dup-choices">
              <button className="dup-choice" type="button" onClick={() => openDuplicateStep('single')}><strong>A — New event for the same client</strong><span>A separate booking with its own drawer. Nothing stays linked. Change the event name, date, branch, location, hours or time before it is created.</span></button>
              <button className="dup-choice" type="button" onClick={() => openDuplicateStep('rows')}><strong>B — More days or regions of this event</strong><span>One booking across several rows: quote, invoice, status, notes and files stay in sync. Date, branch, event name, location, hours, times, products, attendants and Excl JC are per row.</span></button>
            </div>
            <div className="modal-actions"><button className="ghost-button" type="button" onClick={closeDuplicateDialog}>Cancel</button></div>
          </> : null}
          {duplicateDialog.step === 'single' && duplicateDialog.single ? <>
            <p>Change what differs for the new event. The client stays the same; the rest is copied from the row above and can still be edited on the board afterwards.</p>
            <div className="rt-table-wrap dup-table-wrap"><table className="rt-table dup-rows">
              <thead><tr><th>Client</th><th>Event name</th><th>Date</th><th>Branch</th><th>Location</th><th>Hours</th><th>Time</th></tr></thead>
              <tbody><tr><td className="dup-client">{duplicateSourceEvent.name}</td>{renderDuplicateDraftCells('single', 0, duplicateDialog.single)}</tr></tbody>
            </table></div>
            <div className="dup-drawer-note">The new event starts with an <strong>empty drawer</strong> (no updates, files or booking form). Use <em>Copy with drawer info</em> only when it really needs the same files and notes.</div>
            <div className="modal-actions dup-actions">
              <button className="ghost-button" type="button" onClick={() => openDuplicateStep('reason')}>Back</button>
              <span className="dup-spacer" />
              <button className="ghost-button" type="button" disabled={duplicateDialog.saving} onClick={() => void runDuplicateEvent(true)}>Copy with drawer info</button>
              <button className="primary-button" type="button" disabled={duplicateDialog.saving} onClick={() => void runDuplicateEvent(false)}>{duplicateDialog.saving ? 'Creating…' : 'Create without drawer info'}</button>
            </div>
          </> : null}
          {duplicateDialog.step === 'rows' ? <>
            <p>Each row below becomes a linked day or region. Press <strong>+</strong> to add one, then change what differs. The date stays the same until you change it (extra regions on one day are common), so set it for extra days. Products and quantities are copied and can be changed on the board afterwards.</p>
            <div className="rt-table-wrap dup-table-wrap"><table className="rt-table dup-rows">
              <thead><tr><th>Client</th><th>Event name</th><th>Date</th><th>Branch</th><th>Location</th><th>Hours</th><th>Time</th><th></th></tr></thead>
              <tbody>
                <tr className="dup-source"><td>{duplicateSourceEvent.name}</td><td>{duplicateSourceEvent.eventTitle || '—'}</td><td>{formatDateDisplay(duplicateSourceEvent.date) || '—'}</td><td>{(duplicateSourceEvent.branch || []).join(', ') || '—'}</td><td className="rt-name" title={duplicateSourceEvent.location}>{duplicateSourceEvent.location || '—'}</td><td>{duplicateSourceEvent.hours || '—'}</td><td>{duplicateSourceEvent.time || '—'}</td><td className="webstats-muted">this row</td></tr>
                {duplicateDialog.rows.map((row, index) => <tr key={index}>
                  <td className="webstats-muted">{duplicateSourceEvent.name}</td>
                  {renderDuplicateDraftCells('rows', index, row)}
                  <td><button className="row-delete" type="button" title="Remove this row" onClick={() => removeLinkedRowDraft(index)}>X</button></td>
                </tr>)}
              </tbody>
            </table></div>
            <div className="modal-actions dup-actions">
              <button className="ghost-button" type="button" onClick={addLinkedRowDraft}>+ Add a day or region</button>
              <span className="dup-spacer" />
              <button className="ghost-button" type="button" onClick={() => openDuplicateStep('reason')}>Back</button>
              <button className="primary-button" type="button" disabled={!duplicateDialog.rows.length || duplicateDialog.saving} onClick={() => void runCreateLinkedRows()}>{duplicateDialog.saving ? 'Creating…' : `Create ${duplicateDialog.rows.length || ''} linked ${duplicateDialog.rows.length === 1 ? 'row' : 'rows'}`}</button>
            </div>
          </> : null}
          {dupDateEditor ? <DateInlineEditor value={dupDateEditor.value} allowPastDates={duplicateAllowPastDates} onChange={(nextValue) => setDupDateEditor((current) => (current ? { ...current, value: nextValue } : current))} onCancel={() => setDupDateEditor(null)} onApply={applyDuplicateDate} /> : null}
        </div>
      </ModalShell> : null}
      {groupStatusPrompt ? <ModalShell title="Linked booking" onClose={() => setGroupStatusPrompt(null)}><div className="simple-stack"><p>This row is one of <strong>{groupStatusPrompt.count}</strong> linked rows. Set the status to <strong>{groupStatusPrompt.statusName}</strong> on all of them, or only this one?</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setGroupStatusPrompt(null)}>Cancel</button><button className="ghost-button" type="button" onClick={() => applyGroupStatusChoice(false)}>Only this one</button><button className="primary-button" type="button" onClick={() => applyGroupStatusChoice(true)}>All {groupStatusPrompt.count} linked rows</button></div></div></ModalShell> : null}
      {groupSnappicPrompt ? <ModalShell title="Linked booking" onClose={() => setGroupSnappicPrompt(null)}><div className="simple-stack"><p>This row is one of <strong>{groupSnappicPrompt.count}</strong> linked rows. {groupSnappicPrompt.value ? <>Set Snappic to <strong>{groupSnappicPrompt.value}</strong></> : 'Clear Snappic'} on all of them, or only this one?</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => setGroupSnappicPrompt(null)}>Cancel</button><button className="ghost-button" type="button" onClick={() => applyGroupSnappicChoice(false)}>Only this one</button><button className="primary-button" type="button" onClick={() => applyGroupSnappicChoice(true)}>All {groupSnappicPrompt.count} linked rows</button></div></div></ModalShell> : null}
      {noticeDialog.isOpen ? <ModalShell title={noticeDialog.title} onClose={closeNotice}><div className="simple-stack"><p>{noticeDialog.message}</p><div className="modal-actions"><button className="primary-button" type="button" onClick={closeNotice}>OK</button></div></div></ModalShell> : null}
    </div>
  );
}

function renderPinIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-5.5-5.64-5.5-10A5.5 5.5 0 0 1 12 5.5 5.5 5.5 0 0 1 17.5 11c0 4.36-5.5 10-5.5 10Zm0-7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" fill="currentColor" /></svg>;
}

function buildGoogleMapsExternalUrl(location) {
  if (typeof location?.locationLat === 'number' && typeof location?.locationLng === 'number') {
    return 'https://www.google.com/maps/search/?api=1&query=' + location.locationLat + ',' + location.locationLng;
  }
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(location?.address || location?.location || '');
}

function LocationInputField({ value, title, placeholder, readOnly, className = 'inline-input', compact = false, onFocus, onTextChange, onPlaceSelect, onOpenMap, hasCoordinates }) {
  const inputRef = useRef(null);
  const autocompleteRef = useRef(null);
  const listenerRef = useRef(null);
  const initPromiseRef = useRef(null);
  const textChangeRef = useRef(onTextChange);
  const placeSelectRef = useRef(onPlaceSelect);

  useEffect(() => {
    textChangeRef.current = onTextChange;
    placeSelectRef.current = onPlaceSelect;
  }, [onPlaceSelect, onTextChange]);

  const ensureAutocomplete = useCallback(() => {
    if (readOnly || !hasGoogleMapsApiKey() || !inputRef.current) {
      return Promise.resolve();
    }
    if (autocompleteRef.current) {
      return Promise.resolve();
    }
    if (initPromiseRef.current) {
      return initPromiseRef.current;
    }

    initPromiseRef.current = loadGoogleMapsApi()
      .then((google) => {
        if (!google?.maps?.places || !inputRef.current || autocompleteRef.current) {
          return;
        }
        autocompleteRef.current = new google.maps.places.Autocomplete(inputRef.current, {
          componentRestrictions: { country: 'za' },
          fields: ['formatted_address', 'geometry', 'place_id', 'name'],
        });
        listenerRef.current = autocompleteRef.current.addListener('place_changed', () => {
          const place = autocompleteRef.current?.getPlace?.();
          const parsed = extractPlaceResult(place, '');
          window.setTimeout(() => {
            const committedAddress =
              inputRef.current?.value ||
              parsed.location ||
              place?.formatted_address ||
              place?.name ||
              '';
            if (inputRef.current && committedAddress) {
              inputRef.current.value = committedAddress;
            }
            textChangeRef.current?.(committedAddress);
            placeSelectRef.current?.({
              ...parsed,
              location: committedAddress,
            });
          }, 0);
        });
      })
      .catch((error) => {
        console.error('Failed to mount board address autocomplete', error);
      })
      .finally(() => {
        initPromiseRef.current = null;
      });

    return initPromiseRef.current;
  }, [readOnly]);

  // The Google address search is attached when the field is first focused
  // (onFocus below), not when it mounts: a board has a Location cell per row,
  // and setting up ~200 Google Autocomplete widgets on every board load was
  // needless work (and 200 deprecation warnings in the console).
  useEffect(() => {
    if (readOnly || !hasGoogleMapsApiKey()) {
      return;
    }

    return () => {
      if (listenerRef.current && window.google?.maps?.event) {
        window.google.maps.event.removeListener(listenerRef.current);
        listenerRef.current = null;
      }
      autocompleteRef.current = null;
      initPromiseRef.current = null;
    };
  }, [ensureAutocomplete, readOnly]);

  return <div className={[compact ? 'location-field compact' : 'location-field', hasCoordinates ? 'has-pin' : ''].join(' ').trim()}><input ref={inputRef} className={className} title={title || value || ''} value={value || ''} readOnly={readOnly} autoComplete="new-password" spellCheck={false} placeholder={placeholder} onFocus={(event) => {
    void ensureAutocomplete();
    onFocus?.(event);
  }} onChange={(event) => onTextChange?.(event.target.value)} onBlur={() => {
    const nextValue = inputRef.current?.value || '';
    onTextChange?.(nextValue);
  }} />{typeof onOpenMap === 'function' ? <button className="location-pin-button" type="button" title={hasCoordinates ? 'View map' : 'Select an address first'} disabled={!hasCoordinates} onClick={onOpenMap}>{renderPinIcon()}</button> : null}</div>;
}

function LocationMapPreview({ location }) {
  const mapRef = useRef(null);

  useEffect(() => {
    let isActive = true;
    let marker = null;
    let map = null;
    let initTimeoutId = null;
    let resizeTimeoutId = null;

    void loadGoogleMapsApi().then(() => {
      if (!isActive || !mapRef.current || !window.google?.maps || typeof location?.locationLat !== 'number' || typeof location?.locationLng !== 'number') {
        return;
      }

      initTimeoutId = window.setTimeout(() => {
        if (!isActive || !mapRef.current) {
          return;
        }

        const center = { lat: location.locationLat, lng: location.locationLng };
        map = new window.google.maps.Map(mapRef.current, {
          center,
          zoom: 15,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        });
        marker = new window.google.maps.Marker({ position: center, map });

        resizeTimeoutId = window.setTimeout(() => {
          if (!isActive || !map) {
            return;
          }
          if (window.google?.maps?.event?.trigger) {
            window.google.maps.event.trigger(map, 'resize');
          }
          map.setCenter(center);
        }, 60);
      }, 30);
    }).catch((error) => {
      console.error('Google Maps preview failed to load', error);
    });

    return () => {
      isActive = false;
      if (initTimeoutId != null) {
        window.clearTimeout(initTimeoutId);
      }
      if (resizeTimeoutId != null) {
        window.clearTimeout(resizeTimeoutId);
      }
      if (marker?.setMap) {
        marker.setMap(null);
      }
    };
  }, [location]);

  return <div className="map-preview-canvas" ref={mapRef} />;
}

function renderEventFields(
  form,
  setForm,
  branchAbbreviations,
  branchFullNames,
  productAbbreviations,
  productFullNames,
  statusNames,
  paymentNames,
  accountNames,
  yesNoNames,
  attendantOptions,
  openLocationPreview,
  mainNameSuggestions,
  hoursSuggestions
) {
  const groupedAttendants = [];
  const branchBuckets = new Map();
  const ungrouped = [];

  (attendantOptions || []).forEach((option) => {
    const fullName = String(option?.fullName || "").trim();
    if (!fullName) {
      return;
    }
    const branchKey = String(option?.branchKey || "").trim();
    if (!branchKey) {
      ungrouped.push(fullName);
      return;
    }
    const list = branchBuckets.get(branchKey) || [];
    list.push(fullName);
    branchBuckets.set(branchKey, list);
  });

  branchAbbreviations.forEach((branchKey) => {
    const names = (branchBuckets.get(branchKey) || []).slice().sort((left, right) => left.localeCompare(right));
    if (names.length) {
      groupedAttendants.push({
        label: branchFullNames[branchKey] || branchKey,
        options: names,
      });
    }
  });

  if (ungrouped.length) {
    groupedAttendants.push({
      label: "Other",
      options: ungrouped.slice().sort((left, right) => left.localeCompare(right)),
    });
  }

  return (
    <>
      <label>
        <span>Name / Item</span>
        <AutocompleteTextInput
          className="text-input"
          required
          value={form.name}
          suggestions={mainNameSuggestions}
          minMenuWidth={320}
          onChange={(nextValue) => setForm((current) => ({ ...current, name: nextValue }))}
        />
      </label>
      <label>
        <span>Event name</span>
        <input
          className="text-input"
          placeholder="Event Name"
          value={form.eventTitle || ""}
          onChange={(event) => setForm((current) => ({ ...current, eventTitle: event.target.value }))}
        />
      </label>
      <label>
        <span>Date</span>
        <input
          className="text-input"
          type="date"
          required
          value={form.date}
          onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))}
        />
      </label>
      <label>
        <span>Hours</span>
        <AutocompleteTextInput
          className="text-input"
          value={form.hours}
          suggestions={hoursSuggestions}
          minMenuWidth={160}
          onChange={(nextValue) => setForm((current) => ({ ...current, hours: nextValue }))}
        />
      </label>
      <label>
        <span>Branch</span>
        <select value={form.branch[0]} onChange={(event) => setForm((current) => ({ ...current, branch: [event.target.value] }))}>
          {branchAbbreviations.map((option) => (
            <option key={option} value={option} title={branchFullNames[option] || option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Product</span>
        <select value={form.products[0] || ""} onChange={(event) => setForm((current) => ({ ...current, products: event.target.value ? [event.target.value] : [] }))}>
          <option value="">Select product</option>
          {productAbbreviations.map((option) => (
            <option key={option} value={option} title={productFullNames[option] || option}>
              {productFullNames[option] || option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Status</span>
        <select value={form.status} onChange={(event) => setForm((current) => ({ ...current, status: event.target.value }))}>
          {statusNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
        <label className="full-span">
          <span>Location</span>
          <LocationInputField
            value={form.location || ""}
            placeholder="Start typing address"
            className="text-input"
            onTextChange={(nextValue) => setForm((current) => ({ ...current, location: nextValue, locationPlaceId: "", locationLat: null, locationLng: null }))}
            onPlaceSelect={(place) => setForm((current) => ({ ...current, ...place }))}
            onOpenMap={() => openLocationPreview({ name: form.name || "New event", location: form.location || "", locationLat: form.locationLat, locationLng: form.locationLng })}
            hasCoordinates={typeof form.locationLat === "number" && typeof form.locationLng === "number"}
          />
        </label>
      <label>
        <span>Payment</span>
        <select value={form.paymentStatus} onChange={(event) => setForm((current) => ({ ...current, paymentStatus: event.target.value }))}>
          {paymentNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Accounts</span>
        <select value={form.accounts} onChange={(event) => setForm((current) => ({ ...current, accounts: event.target.value }))}>
          {accountNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Vinyl</span>
        <select value={form.vinyl} onChange={(event) => setForm((current) => ({ ...current, vinyl: event.target.value }))}>
          {yesNoNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>GS / AI</span>
        <select value={form.gsAi} onChange={(event) => setForm((current) => ({ ...current, gsAi: event.target.value }))}>
          {yesNoNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Images sent</span>
        <select value={form.imagesSent} onChange={(event) => setForm((current) => ({ ...current, imagesSent: event.target.value }))}>
          {yesNoNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Snappic</span>
        <select value={form.snappic} onChange={(event) => setForm((current) => ({ ...current, snappic: event.target.value }))}>
          {yesNoNames.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Attendant/s</span>
        <select value={form.attendants[0] || ""} onChange={(event) => setForm((current) => ({ ...current, attendants: event.target.value ? [event.target.value] : [] }))}>
          <option value="">Select attendant</option>
          {groupedAttendants.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.options.map((option) => (
                <option key={option} value={option} title={option}>
                  {option}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        <span>Ex. VAT</span>
        <input className="text-input" value={form.exVat} onChange={(event) => setForm((current) => ({ ...current, exVat: event.target.value }))} />
      </label>
      <label>
        <span>Package only</span>
        <input className="text-input" value={form.packageOnly} onChange={(event) => setForm((current) => ({ ...current, packageOnly: event.target.value }))} />
      </label>
    </>
  );
}
function renderCell({ columnKey, event, openDrawer, updateEventField, updateEventLocationText, applyEventLocation, updateEventCustomField, dateEditor, setDateEditor, openDateEditor, closeDateEditor, applyEventDate, openBranchSelector, openProductSelector, openStatusSelector, openManagedSingleSelector, openAttendantSelector, openCustomOptionSelector, branchStyles, branchFullNames, productStyles, productFullNames, statusStyles, managedSingleStyles, attendantStyles, customItemStyles, customColumns, customColumnWidths, setActiveRowId, openLocationPreview, mainNameSuggestions, hoursSuggestions, canEdit, allowPastDates, creatorProfileMap, groupSizes, groupFilterId, toggleGroupFilter }) {
    if (columnKey === 'name') {
      const creatorProfile = creatorProfileMap.get(String(event.createdByUserId || '')) || null;
      const creatorName = creatorProfile?.fullName || event.createdByName || '';
      const creatorProfilePic = creatorProfile?.profilePic || '';
      const isNewWebRequest = event.status === 'Web Request';
      const hasStatusChanger = Boolean(event.firstStatusChangeByUserId);
      const statusChangerProfile = hasStatusChanger ? creatorProfileMap.get(String(event.firstStatusChangeByUserId || '')) || null : null;
      const statusChangerName = statusChangerProfile?.fullName || event.firstStatusChangeByName || '';
      const statusChangerPic = statusChangerProfile?.profilePic || event.firstStatusChangeByProfilePic || '';
      const avatarNode = isNewWebRequest
        ? <span className="row-creator-avatar is-new-request-badge" title="New web request">NEW</span>
        : <span className="row-creator-avatar" title={(hasStatusChanger ? statusChangerName : creatorName) || 'Created by user'}>{hasStatusChanger ? (statusChangerPic ? <img src={statusChangerPic} alt={statusChangerName || 'Status changed by'} /> : getInitials(statusChangerName || '')) : (creatorProfilePic ? <img src={creatorProfilePic} alt={creatorName || 'Creator'} /> : getInitials(creatorName || ''))}</span>;
      const groupSize = event.bookingGroupId ? (groupSizes.get(event.bookingGroupId) || 1) : 0;
      // The badge sits ON the avatar (absolute corner) - as a 4th grid child it
      // took the name column and squashed the name/event-name inputs (2026-10-12).
      const isGroupFiltered = Boolean(groupFilterId) && groupFilterId === event.bookingGroupId;
      const groupBadge = groupSize ? <button className={["row-group-badge", isGroupFiltered ? "is-active" : ""].join(" ").trim()} type="button" title={isGroupFiltered ? 'Showing only this linked booking. Click to show everything again.' : `Linked booking: ${groupSize} rows on this board share quote, invoice, status, notes and files. Click to show only these rows.`} aria-pressed={isGroupFiltered} onClick={(clickEvent) => { clickEvent.stopPropagation(); toggleGroupFilter?.(event.bookingGroupId); }}>{groupSize}</button> : null;
      return <div className="name-cell"><button className="plus-trigger" type="button" onClick={() => openDrawer(event.id)}>-</button><span className="row-avatar-wrap">{avatarNode}{groupBadge}</span><div className="name-cell-copy"><AutocompleteTextInput className="inline-input inline-name" title={event.name} value={event.name} readOnly={!canEdit} suggestions={mainNameSuggestions} minMenuWidth={320} onFocus={() => setActiveRowId(event.id)} onChange={(nextValue) => updateEventField(event.id, 'name', nextValue, TYPING_SAVE)} /><input className="inline-input inline-event-title" title={event.eventTitle || ''} placeholder="Event Name" value={event.eventTitle || ''} readOnly={!canEdit} onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventField(event.id, 'eventTitle', inputEvent.target.value, TYPING_SAVE)} /></div></div>;
    }
  if (columnKey === 'hours') return <AutocompleteTextInput className="inline-input inline-hours" title={event.hours} value={event.hours} readOnly={!canEdit} suggestions={hoursSuggestions} minMenuWidth={150} onFocus={() => setActiveRowId(event.id)} onChange={(nextValue) => updateEventField(event.id, 'hours', nextValue, TYPING_SAVE)} />;
  if (columnKey === 'time') return <input className="inline-input inline-time" title={event.time || ''} value={event.time || ''} readOnly={!canEdit} placeholder="e.g. 12:00 - 14:00" onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventField(event.id, 'time', inputEvent.target.value, TYPING_SAVE)} />;
  if (columnKey === 'location') return <LocationInputField value={event.location || ''} title={event.location || ''} readOnly={!canEdit} placeholder='Start typing address' onFocus={() => setActiveRowId(event.id)} onTextChange={(nextValue) => updateEventLocationText(event.id, nextValue, TYPING_SAVE)} onPlaceSelect={(place) => applyEventLocation(event.id, place)} onOpenMap={() => openLocationPreview(event)} hasCoordinates={typeof event.locationLat === 'number' && typeof event.locationLng === 'number'} compact />;
  if (columnKey === 'exVat') return <input className="inline-input inline-number" value={event.exVat ?? ''} readOnly={!canEdit} onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventField(event.id, 'exVat', inputEvent.target.value, TYPING_SAVE)} />;
  if (columnKey === 'exVatAuto') return <span title={String(event.exVatAuto || '')}>{event.exVatAuto || ''}</span>;
  if (columnKey === 'packageOnly') return <input className="inline-input inline-number" value={event.packageOnly ?? ''} readOnly={!canEdit} onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventField(event.id, 'packageOnly', inputEvent.target.value, TYPING_SAVE)} />;
  if (columnKey === 'quoteNumber' || columnKey === 'invoiceNumber') return <span title={event[columnKey] || ''}>{event[columnKey] || ''}</span>;
  if (columnKey === 'date') return dateEditor.eventId === event.id && dateEditor.columnKey === 'date' ? <DateInlineEditor value={dateEditor.value} allowPastDates={allowPastDates} onChange={(nextValue) => setDateEditor((current) => ({ ...current, value: nextValue }))} onCancel={closeDateEditor} onApply={() => applyEventDate(event.id, dateEditor.value, 'date')} /> : <button className='cell-select-button date-cell-button' type='button' title={event.date || ''} disabled={!canEdit} onClick={() => openDateEditor(event, 'date')}><span>{formatDateDisplay(event.date) || 'Pick date'}</span></button>;
  if (columnKey === 'branch') return <button className='cell-select-button' type='button' title={event.branch.map((item) => branchFullNames[item] || item).join(', ')} disabled={!canEdit} onClick={() => openBranchSelector(event.id)}><CompactTagList items={event.branch} styles={branchStyles} /></button>;
  if (columnKey === 'products') return <button className='cell-select-button' type='button' title={event.products.map((item) => productFullNames[item] || item).join(', ')} disabled={!canEdit} onClick={() => openProductSelector(event.id)}><CompactTagList items={event.products} styles={productStyles} quantities={event.productQuantities} /></button>;
  if (columnKey === 'digitalOnly') return <label className='digital-only-cell' title='Digital Only'><input type='checkbox' checked={Boolean(event.digitalOnly)} disabled={!canEdit} onChange={(inputEvent) => updateEventField(event.id, 'digitalOnly', inputEvent.target.checked)} /></label>;
  if (columnKey === 'status') return <button className='cell-select-button' type='button' title={event.status || ''} disabled={!canEdit} onClick={() => openStatusSelector(event.id)}><Tag value={event.status || ''} styles={statusStyles} placeholder='' /></button>;
  if (columnKey === 'paymentStatus') return <button className='cell-select-button' type='button' title={event.paymentStatus || ''} disabled={!canEdit} onClick={() => openManagedSingleSelector('paymentStatus', event.id)}><Tag value={event.paymentStatus || ''} styles={managedSingleStyles.paymentStatus || {}} placeholder='' width={90} className='managed-finance-pill' /></button>;
  if (columnKey === 'accounts') return <button className='cell-select-button' type='button' title={event.accounts || ''} disabled={!canEdit} onClick={() => openManagedSingleSelector('accounts', event.id)}><Tag value={event.accounts || ''} styles={managedSingleStyles.accounts || {}} placeholder='' width={90} className='managed-finance-pill' /></button>;
  if (['vinyl', 'gsAi', 'imagesSent', 'snappic'].includes(columnKey)) return <button className='cell-select-button' type='button' title={event[columnKey] || ''} disabled={!canEdit} onClick={() => openManagedSingleSelector(columnKey, event.id)}><Tag value={event[columnKey] || ''} styles={managedSingleStyles[columnKey] || {}} placeholder='' /></button>;
  if (columnKey === 'attendants') return <button className='cell-select-button' type='button' title={(event.attendants || []).join(', ')} disabled={!canEdit} onClick={() => openAttendantSelector(event.id)}><CompactNameList items={event.attendants || []} styles={attendantStyles} /></button>;

  const customColumn = customColumns.find((column) => column.key === columnKey);
  if (customColumn) {
    const customValue = (event.customFields || {})[columnKey];
    if (customColumn.type === 'text') return <input className="inline-input" title={String(customValue || '')} value={String(customValue || '')} readOnly={!canEdit} onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventCustomField(event.id, columnKey, inputEvent.target.value, TYPING_SAVE)} />;
    if (customColumn.type === 'number') return <input className="inline-input inline-number" value={String(customValue || '')} readOnly={!canEdit} onFocus={() => setActiveRowId(event.id)} onChange={(inputEvent) => updateEventCustomField(event.id, columnKey, inputEvent.target.value, TYPING_SAVE)} />;
    if (customColumn.type === 'date') return dateEditor.eventId === event.id && dateEditor.columnKey === columnKey ? <DateInlineEditor value={String(customValue || dateEditor.value || '')} allowPastDates={allowPastDates} onChange={(nextValue) => setDateEditor((current) => ({ ...current, value: nextValue }))} onCancel={closeDateEditor} onApply={() => applyEventDate(event.id, dateEditor.value, columnKey)} /> : <button className='cell-select-button date-cell-button' type='button' title={String(customValue || '')} disabled={!canEdit} onClick={() => openDateEditor(event, columnKey)}><span>{formatDateDisplay(String(customValue || '')) || 'Pick date'}</span></button>;
    if (customColumn.type === 'singleItem') return <button className='cell-select-button custom-single-select-button' style={customColumnWidths[columnKey] ? { width: customColumnWidths[columnKey], minWidth: customColumnWidths[columnKey] } : undefined} type='button' title={String(customValue || '')} disabled={!canEdit} onClick={() => openCustomOptionSelector(columnKey, event.id)}><CustomSingleTag value={String(customValue || '')} styles={customItemStyles[columnKey] || {}} width={customColumnWidths[columnKey]} placeholder='' /></button>;
    if (customColumn.type === 'multiItem') return <button className='cell-select-button' type='button' title={(Array.isArray(customValue) ? customValue : []).join(', ')} disabled={!canEdit} onClick={() => openCustomOptionSelector(columnKey, event.id)}><CompactTagList items={Array.isArray(customValue) ? customValue : []} styles={customItemStyles[columnKey] || {}} wide /></button>;
  }

  return <span title={String(event[columnKey] || '')}>{event[columnKey] || ''}</span>;
}

function getEventMonth(event) {
  if (event.date) {
    return monthNames[new Date(event.date).getMonth()];
  }
  return event.draftMonth || 'January';
}

function sortEvents(left, right) {
  const leftMonth = monthNames.indexOf(getEventMonth(left));
  const rightMonth = monthNames.indexOf(getEventMonth(right));
  if (leftMonth !== rightMonth) {
    return leftMonth - rightMonth;
  }
  const leftIsDraft = !left.date;
  const rightIsDraft = !right.date;
  if (leftIsDraft && rightIsDraft) {
    return String(left.id).localeCompare(String(right.id));
  }
  if (leftIsDraft) {
    return 1;
  }
  if (rightIsDraft) {
    return -1;
  }
  return new Date(left.date) - new Date(right.date);
}
function getContrastColor(hex) {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.7 ? '#233142' : '#ffffff';
}

function getManagedOptionNames(optionsByKey, columnKey) {
  return (optionsByKey[columnKey] || []).map((option) => option.name);
}

function getPreferenceStorageIdentity(user) {
  const email = String(user?.email || '').trim().toLowerCase();
  if (email) {
    return email;
  }
  return String(user?.id || '').trim();
}

function getMonthOrderStorageKey(userIdentity) {
  return `selfiebox-month-order-${userIdentity}`;
}

function getBoardViewStorageKey(userIdentity) {
  return `selfiebox-board-view-${userIdentity}`;
}

function getSavedFilterViewsStorageKey(userIdentity) {
  return `selfiebox-saved-filter-views-${userIdentity}`;
}

function getActiveFilterStateStorageKey(userIdentity) {
  return `selfiebox-active-filter-state-${userIdentity}`;
}

function readUserScopedStorage({ currentUser, getKey, fallbackValue = null }) {
  if (!currentUser || typeof window === 'undefined') {
    return fallbackValue;
  }

  const currentIdentity = getPreferenceStorageIdentity(currentUser);
  const currentKey = getKey(currentIdentity);
  const legacyKey = currentUser?.id ? getKey(String(currentUser.id)) : '';

  try {
    const currentRaw = window.localStorage.getItem(currentKey);
    if (currentRaw !== null) {
      return JSON.parse(currentRaw);
    }

    if (legacyKey && legacyKey !== currentKey) {
      const legacyRaw = window.localStorage.getItem(legacyKey);
      if (legacyRaw !== null) {
        window.localStorage.setItem(currentKey, legacyRaw);
        return JSON.parse(legacyRaw);
      }
    }
  } catch {
    return fallbackValue;
  }

  return fallbackValue;
}

function writeUserScopedStorage({ currentUser, getKey, value }) {
  if (!currentUser || typeof window === 'undefined') {
    return;
  }

  const currentIdentity = getPreferenceStorageIdentity(currentUser);
  const currentKey = getKey(currentIdentity);
  const legacyKey = currentUser?.id ? getKey(String(currentUser.id)) : '';
  const serialized = JSON.stringify(value);

  window.localStorage.setItem(currentKey, serialized);
  if (legacyKey && legacyKey !== currentKey) {
    window.localStorage.removeItem(legacyKey);
  }
}

function columnTitle(columnKey) {
  const titles = { paymentStatus: 'Payment', accounts: 'Accounts', vinyl: 'Vinyl', gsAi: 'GS / AI', imagesSent: 'Images Sent', snappic: 'Snappic' };
  return titles[columnKey] || columnKey;
}

function AutocompleteTextInput({ value, onChange, suggestions = [], readOnly = false, className = '', onFocus, title, placeholder, required = false, minMenuWidth = 220 }) {
  const [isFocused, setIsFocused] = useState(false);
  const wrapperRef = useRef(null);
  const [menuStyle, setMenuStyle] = useState(null);
  const normalizedValue = String(value || '');
  const normalizedPrefix = normalizedValue.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!normalizedPrefix) {
      return [];
    }

    return suggestions
      .filter((option) => option.toLowerCase().startsWith(normalizedPrefix))
      .slice(0, 8);
  }, [normalizedPrefix, suggestions]);

  const showSuggestions = !readOnly && isFocused && normalizedPrefix.length > 0 && matches.length > 0;

  useLayoutEffect(() => {
    if (!showSuggestions || !wrapperRef.current) {
      return;
    }

    const updatePosition = () => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) {
        return;
      }

      setMenuStyle({
        top: rect.bottom + 4,
        left: rect.left,
        minWidth: Math.max(minMenuWidth, rect.width),
        maxWidth: Math.max(minMenuWidth, 380),
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [showSuggestions, minMenuWidth, normalizedValue]);

  return (
    <div ref={wrapperRef} className="autocomplete-field">
      <input
        className={className}
        title={title}
        value={normalizedValue}
        readOnly={readOnly}
        placeholder={placeholder}
        required={required}
        autoComplete="off"
        onFocus={(event) => {
          setIsFocused(true);
          onFocus?.(event);
        }}
        onBlur={() => {
          window.setTimeout(() => {
            setIsFocused(false);
          }, 120);
        }}
        onChange={(event) => onChange(event.target.value)}
      />
      {showSuggestions && menuStyle ? createPortal(
        <div className="autocomplete-popover autocomplete-popover-portal" style={menuStyle}>
          {matches.map((option) => (
            <button
              key={option}
              className="autocomplete-option"
              type="button"
              onMouseDown={(event) => {
                event.preventDefault();
                onChange(option);
                setIsFocused(false);
              }}
            >
              {option}
            </button>
          ))}
        </div>,
        document.body
      ) : null}
    </div>
  );
}

function ColorSwatchPicker({ value, onChange, className = '' }) {
  const [open, setOpen] = useState(false);
  const pickerRef = useRef(null);
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);
  const [menuStyle, setMenuStyle] = useState(null);
  const palette = value && !COLOR_SWATCHES.includes(value) ? [value, ...COLOR_SWATCHES] : COLOR_SWATCHES;

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) {
      return;
    }

    const updatePosition = () => {
      if (!triggerRef.current) {
        return;
      }

      const rect = triggerRef.current.getBoundingClientRect();
      const menuWidth = 228;
      const estimatedHeight = 170;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const left = Math.min(
        Math.max(8, rect.left),
        Math.max(8, viewportWidth - menuWidth - 8)
      );
      const openAbove = rect.bottom + estimatedHeight > viewportHeight - 8 && rect.top > estimatedHeight;
      const top = openAbove
        ? Math.max(8, rect.top - estimatedHeight - 6)
        : Math.min(viewportHeight - estimatedHeight - 8, rect.bottom + 6);

      setMenuStyle({
        position: 'fixed',
        top: `${top}px`,
        left: `${left}px`,
        width: `${menuWidth}px`,
        zIndex: 1300,
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleOutsideClick = (event) => {
      const withinTrigger = pickerRef.current?.contains(event.target);
      const withinPopover = popoverRef.current?.contains(event.target);
      if (!withinTrigger && !withinPopover) {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [open]);

  return (
    <div ref={pickerRef} className={['color-swatch-picker-wrap', className].filter(Boolean).join(' ')}>
      <button
        ref={triggerRef}
        className="color-swatch-trigger"
        type="button"
        aria-label="Choose color"
        title={value || 'Choose color'}
        onClick={() => setOpen((current) => !current)}
        style={{ background: value || '#d6d6d6' }}
      />
      {open && menuStyle ? createPortal(
        <div ref={popoverRef} className="color-swatch-popover color-swatch-popover-portal" style={menuStyle}>
          <div className="color-swatch-picker">
            {palette.map((color) => (
              <button
                key={color}
                className={['color-swatch-button', value === color ? 'is-selected' : ''].join(' ').trim()}
                type="button"
                aria-label={`Select color ${color}`}
                title={color}
                onClick={() => {
                  onChange(color);
                  setOpen(false);
                }}
                style={{ background: color }}
              />
            ))}
          </div>
          <label className="color-swatch-custom">
            <span>Custom</span>
            <input
              className="color-swatch-native-input"
              type="color"
              value={value || '#d6d6d6'}
              onChange={(event) => {
                onChange(event.target.value);
              }}
            />
          </label>
        </div>,
        document.body
      ) : null}
    </div>
  );
}

function getEventDayShadeClass(event) {
  const value = String(event?.date || '').trim();
  if (!value) {
    return '';
  }

  const isoMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const day = Number(isoMatch[3]);
    return day % 2 === 0 ? 'is-alt-day' : '';
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }

  return parsed.getDate() % 2 === 0 ? 'is-alt-day' : '';
}

// Branch picker for the Duplicate popup: a compact button showing the selected
// branch tag that opens a small grid of all branches. Live has 12 branches, so
// inline pills stacked into a tall column (Johan, 2026-10-09).
function DupBranchPicker({ value, options, styles = {}, fullNames = {}, onChange }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const [menuStyle, setMenuStyle] = useState(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return undefined;
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) setMenuStyle({ top: rect.bottom + 4, left: rect.left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (buttonRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return <>
    <button ref={buttonRef} type="button" className="text-input dup-input dup-branch-button" title={fullNames[value] || value || 'Branch'} onClick={() => setOpen((current) => !current)}>
      {value ? <span className="dup-branch-tag" style={styles[value] || undefined}>{value}</span> : <span className="webstats-muted">Branch</span>}
      <span className="dup-date-icon" aria-hidden="true">&#9662;</span>
    </button>
    {open && menuStyle ? createPortal(<div ref={menuRef} className="dup-branch-menu" style={menuStyle} role="listbox">
      {options.map((option) => { const isSelected = option.abbreviation === value; return <button key={option.abbreviation} type="button" role="option" aria-selected={isSelected} className={['dup-branch-pill', isSelected ? 'is-selected' : ''].join(' ').trim()} style={isSelected ? styles[option.abbreviation] : undefined} title={option.fullName || fullNames[option.abbreviation] || option.abbreviation} onClick={() => { onChange(option.abbreviation); setOpen(false); }}>{option.abbreviation}</button>; })}
    </div>, document.body) : null}
  </>;
}

function DateInlineEditor({ value, allowPastDates = false, onChange, onCancel, onApply }) {
  const [visibleMonth, setVisibleMonth] = useState(() => getCalendarMonth(value));

  useEffect(() => {
    setVisibleMonth(getCalendarMonth(value));
  }, [value]);

  const todayValue = toDateValue(new Date());
  const monthStart = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), 1);
  const leadingDays = (monthStart.getDay() + 6) % 7;
  const daysInMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
  const cells = [];

  for (let index = 0; index < leadingDays; index += 1) {
    cells.push(null);
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateValue = toDateValue(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), day));
    cells.push({ day, dateValue });
  }

  return createPortal(<div className="date-inline-modal" onMouseDown={onCancel} onClick={onCancel}><div className="date-inline-popover calendar-popover" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    <div className="calendar-header">
      <button className="ghost-button calendar-nav" type="button" onClick={() => setVisibleMonth(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() - 1, 1))}>{'<'}</button>
      <strong>{visibleMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</strong>
      <button className="ghost-button calendar-nav" type="button" onClick={() => setVisibleMonth(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1))}>{'>'}</button>
    </div>
    <div className="calendar-weekdays">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((day) => <span key={day}>{day}</span>)}</div>
    <div className="calendar-grid">{cells.map((cell, index) => cell ? <button key={cell.dateValue} className={['calendar-day', value === cell.dateValue ? 'is-selected' : '', !allowPastDates && cell.dateValue < todayValue ? 'is-disabled' : ''].join(' ').trim()} type="button" disabled={!allowPastDates && cell.dateValue < todayValue} onClick={() => onChange(cell.dateValue)}>{cell.day}</button> : <span key={`blank-${index}`} className="calendar-day is-empty" />)}</div>
    <div className="date-inline-actions">
      <button className="ghost-button date-inline-button" type="button" onClick={onCancel}>Cancel</button>
      <button className="primary-button date-inline-button" type="button" onClick={onApply}>Apply</button>
    </div>
  </div></div>, document.body);
}

function formatDateDisplay(value) {
  if (!value) return '';
  const [year, month, day] = String(value).split('-');
  if (!year || !month || !day) return value;
  const monthIndex = Number(month) - 1;
  const shortMonth = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][monthIndex];
  if (!shortMonth) return value;
  return Number(day) + ' ' + shortMonth;
}

function getCalendarMonth(value) {
  if (!value) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  }
  const [year, month] = String(value).split('-');
  return new Date(Number(year), Number(month) - 1, 1);
}

function toDateValue(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

function truncateName(value) {
  return String(value || '').slice(0, 15);
}

function formatFileSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function CompactNameList({ items, styles = {} }) {
  if (!items || items.length === 0) return <span className="empty-cell-value" />;
  const firstItem = items[0];
  const overflowCount = items.length - 1;
  return <div className="compact-name-wrap"><div className="compact-tag-slot"><span className="compact-name-pill" style={styles[firstItem] || undefined} title={firstItem}>{truncateName(firstItem)}</span>{overflowCount > 0 ? <span className="extra-pill extra-pill-corner">+{overflowCount}</span> : null}</div></div>;
}

function CompactTagList({ items, styles, wide = false, quantities }) {
  if (!items || items.length === 0) return <span className="empty-cell-value" />;
  const visibleItems = items.slice(0, 2);
  const overflowCount = items.length - visibleItems.length;
  return <div className={`compact-tag-wrap${wide ? ' is-wide' : ''}`}>{visibleItems.map((item, index) => { const qty = quantities?.[item]; const label = qty > 1 ? `${item} ×${qty}` : item; return <div className="compact-tag-slot" key={String(item) + '-' + index}><Tag value={item} label={label} styles={styles} />{index === 1 && overflowCount > 0 ? <span className="extra-pill extra-pill-corner">+{overflowCount}</span> : null}</div>; })}</div>;
}

function FilterGroup({ title, options, selected, onToggle, styles = {} }) {
  const normalizedOptions = options.map((option) => typeof option === 'string' ? { value: option, label: option } : option);
  const shouldScroll = normalizedOptions.length > 10;
  return <section className="filter-group"><h4>{title}</h4><div className={["filter-options", shouldScroll ? "is-scrollable" : ""].join(" ").trim()}>{normalizedOptions.map((option) => {
    const isSel = selected.includes(option.value);
    const style = isSel ? styles[option.value] : null;
    return <label key={option.value} className={`filter-option${isSel ? ' is-selected' : ''}`} style={style && style.background ? { background: style.background, color: style.color } : undefined}><input type="checkbox" checked={isSel} onChange={() => onToggle(option.value)} /><span title={option.label}>{option.label}</span></label>;
  })}</div></section>;
}

function RegistrationForm({ onSwitchToLogin, clerkAppearance }) {
  const [form, setForm] = useState({ firstName: '', surname: '', designation: '' });
  const [showNameError, setShowNameError] = useState(false);

  const updateFormField = (key, value) => {
    setForm((current) => {
      const next = { ...current, [key]: value };
      window.sessionStorage.setItem(PENDING_REGISTRATION_KEY, JSON.stringify({
        firstName: next.firstName.trim(),
        surname: next.surname.trim(),
        designation: next.designation.trim(),
      }));
      return next;
    });
    if (key === 'firstName' || key === 'surname') {
      setShowNameError(false);
    }
  };

  const handleSignUpClickCapture = (event) => {
    if (!form.firstName.trim() || !form.surname.trim()) {
      event.preventDefault();
      event.stopPropagation();
      setShowNameError(true);
    }
  };

  return (
    <div className="auth-custom-form">
      <div className="auth-form-grid single-column">
        <label>
          <span>First name</span>
          <input className="text-input" required value={form.firstName} onChange={(event) => updateFormField('firstName', event.target.value)} autoComplete="given-name" />
        </label>
        <label>
          <span>Last name</span>
          <input className="text-input" required value={form.surname} onChange={(event) => updateFormField('surname', event.target.value)} autoComplete="family-name" />
        </label>
        <label>
          <span>Designation</span>
          <input className="text-input" value={form.designation} onChange={(event) => updateFormField('designation', event.target.value)} autoComplete="organization-title" />
        </label>
      </div>
      {showNameError ? <div className="auth-error">Please complete first name and last name before creating the account.</div> : null}
      <div className="clerk-auth-shell" onClickCapture={handleSignUpClickCapture}>
        <SignUp
          routing="hash"
          signInUrl="#login"
          appearance={clerkAppearance}
          initialValues={{
            firstName: form.firstName.trim(),
            lastName: form.surname.trim(),
          }}
        />
      </div>
      <div className="auth-actions">
        <button className="ghost-button" type="button" onClick={onSwitchToLogin}>Back to login</button>
      </div>
    </div>
  );
}

function AuthShell({ authMode, setAuthMode }) {
  const clerkAppearance = {
    elements: {
      cardBox: 'clerk-cardbox',
      card: 'clerk-card',
      headerTitle: 'clerk-header-title',
      headerSubtitle: 'clerk-header-subtitle',
      socialButtonsBlockButton: 'clerk-social-button',
      socialButtonsBlockButtonText: 'clerk-social-button-text',
      formButtonPrimary: 'clerk-primary-button',
      footerActionLink: 'clerk-footer-link',
      formFieldInput: 'clerk-input',
      formFieldLabel: 'clerk-label',
    },
  };

  return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-brand">SelfieBox Events Platform</div>
          <h1>{authMode === 'login' ? 'Sign in' : 'Create your account'}</h1>
          <div className="auth-tabs">
            <button className={authMode === 'login' ? 'is-active' : ''} type="button" onClick={() => setAuthMode('login')}>Login</button>
            <button className={authMode === 'register' ? 'is-active' : ''} type="button" onClick={() => setAuthMode('register')}>Register</button>
          </div>
          <div className="clerk-auth-shell">
            {authMode === 'login' ? <SignIn routing="hash" signUpUrl="#register" appearance={clerkAppearance} /> : <RegistrationForm onSwitchToLogin={() => setAuthMode('login')} clerkAppearance={clerkAppearance} />}
          </div>
        </div>
      </div>
    );
}

// Shown while a useResilientQuery board query is failing. loads: the second value
// that hook returns, for each query on the page. overrideMessage: for a page that
// has something more specific to say, shown in place of the usual text.
function BoardLoadNotice({ loads, editingPaused = false, overrideMessage = '' }) {
  let message = overrideMessage;
  if (!message && loads.some((load) => load.stale)) {
    message = editingPaused ? 'Reconnecting to the board... Editing is paused until it is back.' : 'Reconnecting to the board...';
  } else if (!message && loads.some((load) => load.stillTrying)) {
    message = 'The board is taking longer than usual to load. Still trying...';
  }
  if (!message) {
    return null;
  }
  return <div className="inline-loading turnover-loading board-load-notice" role="status"><span className="inline-spinner" aria-hidden="true" />{message}</div>;
}

function LoadingShell() {
  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">SelfieBox Events Platform</div>
        <h1>Loading your account</h1>
        <p>Please wait while you are being logged in.</p>
      </div>
    </div>
  );
}

class DashboardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('Dashboard render failure', error, errorInfo);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="auth-shell">
          <div className="auth-card">
            <div className="auth-brand">SelfieBox Events</div>
            <h1>Dashboard failed to load</h1>
            <p>{this.state.error?.message || 'An unexpected error occurred while loading the dashboard.'}</p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function App() {
  const bookingToken = getBookingTokenFromPath(typeof window !== 'undefined' ? window.location.pathname : '/');
  const [authMode, setAuthMode] = useState('login');

  if (bookingToken) {
    return <BookingPage token={bookingToken} />;
  }

  const isStaging = typeof window !== 'undefined' && /^staging\./.test(window.location.hostname);
  return (
    <>
      {isStaging ? <div className="staging-banner">STAGING — test copy with old data. Nothing here affects the live dashboard.</div> : null}
      <AuthLoading>
        <LoadingShell />
      </AuthLoading>
      <Unauthenticated>
        <AuthShell authMode={authMode} setAuthMode={setAuthMode} />
      </Unauthenticated>
      <Authenticated>
        <DashboardErrorBoundary>
          <DashboardApp />
        </DashboardErrorBoundary>
      </Authenticated>
    </>
  );
}

function BookingDrawerSummary({ booking }) {
  const formData = booking?.formData || {};
  const snapshots = Array.isArray(booking?.snapshots) ? booking.snapshots : [];
  const changeLog = Array.isArray(booking?.changeLog) ? booking.changeLog : [];
  const rows = [
    ['Product', formData.product],
    ['Booking Type', formData.customerType],
    ['Company Name', formData.companyName],
    ['Event Name', formData.eventName],
    ['Contact Person', formData.contactPerson],
    ['Cell', formData.cell],
    ['Email', formData.email],
    ['Date of Event', formData.eventDate],
    ['Region', formData.region],
    ['Address', formData.address],
    ['Point of Contact', formData.pointOfContactName],
    ['Point of Contact Number', formData.pointOfContactNumber],
    ['Setup Time', formData.setupTime],
    ['Event Start Time', formData.eventStartTime],
    ['Event Finish Time', formData.eventFinishTime],
    ['Optional Extras', Array.isArray(formData.optionalExtras) ? formData.optionalExtras.join(', ') : ''],
    ['Design Yourself', formData.designYourself],
    ['Notes / Special Instructions', formData.notes],
    ['Ts and Cs', formData.acceptedTerms ? 'Accepted' : 'Pending'],
  ];

  const visibleRows = rows.filter(([, value]) => String(value || '').trim());
  if (!visibleRows.length) {
    return <div className="empty-month">No booking details submitted yet.</div>;
  }

  return (
    <div className="booking-summary-grid">
      {visibleRows.map(([label, value]) => (
        <div className="booking-summary-row" key={label}>
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
      {snapshots.length ? <div className="booking-summary-row booking-summary-submissions"><span>Saved Forms</span><div className="booking-submission-list">{snapshots.map((snapshot) => {
        const label = snapshot.createdByLabel === 'Final Generated'
          ? 'Final Generated'
          : `${snapshot.createdByLabel || snapshot.fileName || 'Booking form'}${snapshot.submittedAt ? ` - ${formatSouthAfricaTimestamp(snapshot.submittedAt)}` : ''}${snapshot.sourceIp ? ` - ${snapshot.sourceIp}` : ''}`;
        return snapshot.url
          ? <a key={snapshot.id} className="booking-submission-link" href={snapshot.url} target="_blank" rel="noreferrer">{label}</a>
          : <span key={snapshot.id} className="booking-submission-link">{label}</span>;
      })}</div></div> : null}
      {changeLog.length ? <div className="booking-summary-row booking-summary-submissions"><span>Change Log</span><div className="booking-changelog-list">{changeLog.map((entry) => (
        <div className="booking-changelog-entry" key={entry.id}>
          <div className="booking-changelog-meta">
            {entry.createdAtLabel}
            {' · '}
            {entry.source === 'dashboard' ? `Dashboard (${entry.actorName || 'Unknown user'})` : `External${entry.sourceIp ? ` (${entry.sourceIp})` : ''}`}
          </div>
          <ul className="booking-changelog-fields">
            {entry.changes.map((change) => (
              <li key={change.field}><strong>{change.label}:</strong> {change.from ? change.from : <em>empty</em>} {'→'} {change.to ? change.to : <em>empty</em>}</li>
            ))}
          </ul>
        </div>
      ))}</div></div> : null}
    </div>
  );
}

function ModalShell({ title, onClose, children, hideCloseButton = false, closeOnScrimClick = true, panelClassName = '' }) {
  return <div className="modal-scrim" onClick={closeOnScrimClick ? onClose : undefined}><div className={["modal-panel", panelClassName].join(' ').trim()} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}><div className="modal-header"><h3>{title}</h3>{!hideCloseButton ? <button className="modal-close-x" type="button" onClick={onClose}>x</button> : null}</div>{children}</div></div>;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}
function fmtGaDate(s) {
  return (s && s.length === 8) ? `${s.slice(6, 8)}/${s.slice(4, 6)}` : s;
}
const CONV_LABELS = { generate_lead: 'Leads', quote_submit: 'Quote form', contact_submit: 'Contact form', Lead: 'Meta Lead' };

// SEO delta helpers. For most metrics "up = good"; for search position, LOWER is
// better, so `invert` flips it. The ARROW tracks good/bad (not raw sign) so ▲=green
// always means "improved" and ▼=red "declined" — intuitive for rankings too.
function DeltaBadge({ value, invert = false, digits = 0, suffix = '' }) {
  if (value == null || Math.abs(value) < (digits ? 0.05 : 0.5)) {
    return <span className="webseo-delta is-flat">&mdash;</span>;
  }
  const up = value > 0;
  const good = invert ? !up : up;
  const mag = Math.abs(value);
  const shown = digits ? mag.toFixed(digits) : Math.round(mag).toLocaleString();
  return <span className={`webseo-delta ${good ? 'is-good' : 'is-bad'}`}>{good ? '▲' : '▼'} {shown}{suffix}</span>;
}
function fmtPos(p) { return (p || 0) > 0 ? (p).toFixed(1) : '—'; }
function fmtPct(x) { return `${((x || 0) * 100).toFixed(1)}%`; }
function prettyDomain(siteUrl) {
  if (!siteUrl) return '';
  return String(siteUrl).replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/$/, '');
}

// Temp filter: the day the new site went live (adjust if needed).
const SITE_LAUNCH_DATE = '2026-07-02';
const STATS_PERIODS = [
  ['today', 'Today', { startDate: 'today', endDate: 'today' }, 'today'],
  ['last7', '7 days', { startDate: '6daysAgo', endDate: 'today' }, 'last 7 days'],
  ['last30', '30 days', { startDate: '29daysAgo', endDate: 'today' }, 'last 30 days'],
  ['launch', 'Since new site', { startDate: SITE_LAUNCH_DATE, endDate: 'today' }, 'since new site'],
];

// Left-nav for the full-screen analytics area. Third tuple item = "coming soon".
const NAV_ICON = {
  turnover: (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="12" y1="2" x2="12" y2="22" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>),
  website: (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>),
  reporting: (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /></svg>),
  server: (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="8" rx="2" /><rect x="2" y="13" width="20" height="8" rx="2" /><line x1="6" y1="7" x2="6.01" y2="7" /><line x1="6" y1="17" x2="6.01" y2="17" /></svg>),
};

// Left-nav for the Information & Reporting page: top-level items + expandable groups.
const INFO_NAV = [
  { type: 'group', key: 'finances', label: 'Finances', icon: NAV_ICON.turnover, children: [
    { key: 'turnover', label: 'Turnover Figures' },
    { key: 'expenses', label: 'Expenses' },
    { key: 'commission', label: 'Commission' },
    { key: 'salaries', label: 'Salaries' },
    { key: 'directors', label: 'Directors' },
  ] },
  { type: 'group', key: 'web', label: 'Website', icon: NAV_ICON.website, children: [
    { key: 'website', label: 'Website Stats' },
    { key: 'seo', label: 'SEO Stats' },
    { key: 'google-reviews', label: 'Google Reviews' },
    { key: 'ads', label: 'Google Ads' },
    { key: 'ai', label: 'AI Analytics' },
  ] },
  { type: 'group', key: 'reporting', label: 'Reporting', icon: NAV_ICON.reporting, children: [
    { key: 'rep-general', label: 'General' },
    { key: 'rep-clients', label: 'Clients' },
    { key: 'rep-attendants', label: 'Attendants' },
    { key: 'rep-response', label: 'Response Times' },
  ] },
  { type: 'item', key: 'server', label: 'Server Health', icon: NAV_ICON.server },
];

function daysAgoISO(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Search Console has its own ranges (its data lags ~2 days, so windows end 2 days
// back and it has no meaningful "today"). Each maps to absolute GSC dates.
const SEO_PERIODS = [
  ['7d', '7 days'],
  ['28d', '28 days'],
  ['3mo', '3 months'],
  ['launch', 'Since new site'],
];
function seoRange(key) {
  const end = daysAgoISO(2);
  if (key === 'launch') return { startDate: SITE_LAUNCH_DATE, endDate: end, label: 'since new site' };
  const days = key === '7d' ? 7 : key === '3mo' ? 90 : 28;
  const label = key === '7d' ? 'last 7 days' : key === '3mo' ? 'last 3 months' : 'last 28 days';
  return { startDate: daysAgoISO(1 + days), endDate: end, label };
}

// Full-screen Information & Reporting area with its own grouped left-nav.
function WebsiteStatsPage({ onClose, isAdmin, canAccess, initialTab, turnover, reports }) {
  const [tab, setTab] = useState(initialTab || 'turnover');
  const [openGroups, setOpenGroups] = useState({ finances: true, web: true, reporting: true });
  const connectUrl = useQuery(api.ga4.getConnectUrl, (canAccess && isAdmin) ? {} : 'skip');
  const openConnect = () => { if (connectUrl) window.open(connectUrl, '_blank', 'noopener'); };
  const toggleGroup = (key) => setOpenGroups((groups) => ({ ...groups, [key]: !groups[key] }));

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="statspage">
      <aside className="statspage-nav">
        <button className="statspage-back" type="button" onClick={onClose}><span aria-hidden="true">&larr;</span> Back to Dashboard</button>
        <nav className="statspage-menu">
          {INFO_NAV.map((entry) => {
            if (entry.type === 'group') {
              const isOpen = openGroups[entry.key];
              return (
                <div className="statspage-navgroup" key={entry.key}>
                  <button type="button" className={`statspage-navgroup-toggle${isOpen ? ' is-open' : ''}`} aria-expanded={isOpen} onClick={() => toggleGroup(entry.key)}>
                    <span className="statspage-navitem-icon" aria-hidden="true">{entry.icon}</span>
                    <span className="statspage-navgroup-label">{entry.label}</span>
                    <svg className="statspage-navchev" width="14" height="14" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                  {isOpen ? (
                    <div className="statspage-navsub">
                      {entry.children.map((child) => (
                        <button key={child.key} type="button" className={`statspage-navsubitem${tab === child.key ? ' is-active' : ''}${child.soon ? ' is-soon' : ''}`} onClick={() => setTab(child.key)}>
                          <span>{child.label}</span>{child.soon ? <span className="statspage-soon-tag">Soon</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            }
            return (
              <button key={entry.key} type="button" className={`statspage-navitem${tab === entry.key ? ' is-active' : ''}${entry.soon ? ' is-soon' : ''}`} onClick={() => setTab(entry.key)}>
                <span className="statspage-navitem-icon" aria-hidden="true">{entry.icon}</span>
                <span>{entry.label}</span>{entry.soon ? <span className="statspage-soon-tag">Soon</span> : null}
              </button>
            );
          })}
        </nav>
      </aside>
      <main className="statspage-body">
        {tab === 'turnover' ? <TurnoverView isAdmin={isAdmin} turnover={turnover} /> : null}
        {tab === 'expenses' ? <ExpensesView /> : null}
        {tab === 'commission' ? <CommissionView reports={reports} /> : null}
        {tab === 'salaries' ? <SalariesView /> : null}
        {tab === 'directors' ? <DirectorsView /> : null}
        {tab === 'website' ? <WebsiteStatsView isAdmin={isAdmin} connectUrl={connectUrl} openConnect={openConnect} /> : null}
        {tab === 'seo' ? <SeoStatsView isAdmin={isAdmin} connectUrl={connectUrl} openConnect={openConnect} /> : null}
        {tab === 'google-reviews' ? <React.Suspense fallback={<div className="webstats-empty">Loading Google Reviews&hellip;</div>}><GoogleReviewsView isAdmin={isAdmin} /></React.Suspense> : null}
        {tab === 'ads' ? <AdsStatsView isAdmin={isAdmin} connectUrl={connectUrl} openConnect={openConnect} /> : null}
        {tab === 'ai' ? <AIAnalysisView isAdmin={isAdmin} /> : null}
        {tab === 'rep-general' ? <GeneralReportView reports={reports} /> : null}
        {tab === 'rep-clients' ? <ClientsReportView reports={reports} /> : null}
        {tab === 'rep-attendants' ? <AttendantsReportView reports={reports} /> : null}
        {tab === 'rep-response' ? <ResponseTimesReportView reports={reports} /> : null}
        {tab === 'server' ? <ServerHealthView reports={reports} /> : null}
      </main>
    </div>
  );
}

// Turnover history table, now built directly into the Information & Reporting page.
// ---- Finances: Expenses (from Uitgawes.xlsx, 2025 fixed-monthly column) ----
const FINANCE_EXPENSES_2025 = {
  gauteng: { label: 'Gauteng', sections: [
    { title: 'Salaries', items: [['TK Sikonela', 12500], ['Amanda Snyman', 0], ['Joseph', 6955], ['Tshepo', 7490], ['Nicole', 14124], ['Tamika', 8560], ['Stephan', 80000], ['Johan', 80000], ['Andrea', 5500], ['Sara', 4500], ['Gingy', 1440]] },
    { title: 'Vehicles', items: [['Triber 1', 2900], ['Triber 2', 2700], ['Ford Transit', 4200], ['BMW', 9200], ['Hawal', 6400], ['Ford Ranger', 4100]] },
    { title: 'Insurance', items: [['Ford', 1350], ['Doblo', 850], ['Triber', 1230], ['Triber (2)', 960], ['Ranger', 1190], ['Haval', 1700], ['Suzuki', 1000], ['Ford (2)', 1400], ['BMW', 2250], ['Electronic Equipment', 240], ['SASRIA', 205], ['Huisinhoud Coetzee', 614]] },
    { title: 'Services', items: [['Cornelia', 3000], ['Nikita', 4500], ['Sone', 2000], ['Pink Book', 300], ['Bank Fees', 600], ['Google Ads', 10000]] },
    { title: 'Fuel', items: [['Petrol (non-event)', 6000]] },
    { title: 'Donations', items: [['CRC GP (Advertising)', 10000], ['CRC CT (Advertising)', 10000]] },
    { title: 'Office Expenses', items: [['Bull Security', 945], ['Electricity', 1000], ['Rent Malcolm 309', 9000], ['Storage Rent', 10000], ['General Office Expenses', 1000], ['Miscellaneous', 1000]] },
    { title: 'Mobile & Internet', items: [['Office Internet', 1000], ['Office VOIP', 500], ['MTN Stephan', 1300], ['MTN Johan', 2000], ['SAGE Online', 450], ['SAGE EC SB', 450], ['Sage Payroll', 550]] },
  ] },
  capetown: { label: 'Cape Town', sections: [
    { title: 'Salaries', items: [['Barbara Coetzee', 22042], ['Brian', 0], ['Esther', 35145], ['Lucia', 700]] },
    { title: 'Vehicles', items: [['Suzuki EECO', 2900]] },
    { title: 'Mobile & Internet', items: [['Office Internet', 574], ['16 Wenning Internet', 0], ['Sage', 450]] },
    { title: 'Office Expenses', items: [['Armed Response 16 Wenning', 450], ['Electricity', 1000], ['Rent', 11700], ['Storage Rent', 10000], ['General Office Expenses', 1000], ['Miscellaneous', 1000]] },
    { title: 'Services', items: [['Curator', 0], ['Bank Fees', 380], ['Google Ads', 2500]] },
  ] },
};
// Sheet break-even notes (70%/80% margins), shown as chips per scope.
const FINANCE_BREAKEVEN = {
  gauteng: [['Break even @70%', 480000]],
  capetown: [['Break even @80%', 110000], ['Break even @70%', 125000]],
  combined: [['Break even @80%', 530000], ['Break even @70%', 600000]],
};
const finR = (n) => 'R ' + Math.round(n).toLocaleString('en-ZA');

function ExpensesView() {
  const current = useQuery(api.expenses.getCurrent, {});
  const snapshots = useQuery(api.expenses.listSnapshots, {});
  const saveCurrent = useMutation(api.expenses.saveCurrent);
  const createSnapshot = useMutation(api.expenses.createSnapshot);
  const deleteSnapshot = useMutation(api.expenses.deleteSnapshot);

  const [scope, setScope] = useState('combined');
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewSnapshotId, setViewSnapshotId] = useState(null);
  const snapshot = useQuery(api.expenses.getSnapshot, viewSnapshotId ? { id: viewSnapshotId } : 'skip');

  // working copy: saved data once loaded, else the xlsx seed
  useEffect(() => {
    if (current === undefined || draft !== null) return;
    setDraft(structuredClone(current?.data || FINANCE_EXPENSES_2025));
    // eslint-disable-next-line
  }, [current]);

  const viewingSnapshot = Boolean(viewSnapshotId);
  const data = viewingSnapshot ? (snapshot?.data || null) : draft;

  const mutate = (fn) => setDraft((cur) => { const next = structuredClone(cur); fn(next); setDirty(true); return next; });
  const setItem = (rk, si, ii, field, value) => mutate((d) => {
    const item = d[rk].sections[si].items[ii];
    if (field === 'name') item[0] = value;
    else item[1] = Math.max(0, reportParseMoney(value));
  });
  const addItem = (rk, si) => mutate((d) => { d[rk].sections[si].items.push(['New expense', 0]); });
  const removeItem = (rk, si, ii) => mutate((d) => { d[rk].sections[si].items.splice(ii, 1); });
  const addSection = (rk) => {
    const title = window.prompt('New category name:');
    if (!title || !title.trim()) return;
    mutate((d) => { d[rk].sections.push({ title: title.trim(), items: [] }); });
  };
  const renameSection = (rk, si, value) => mutate((d) => { d[rk].sections[si].title = value; });
  const removeSection = (rk, si) => {
    const sec = draft[rk].sections[si];
    if (sec.items.length && !window.confirm(`Remove the whole "${sec.title}" category (${sec.items.length} items)?`)) return;
    mutate((d) => { d[rk].sections.splice(si, 1); });
  };

  const saveChanges = async () => {
    setBusy(true);
    try { await saveCurrent({ data: draft }); setDirty(false); setEditing(false); }
    catch (e) { window.alert('Could not save: ' + (e?.message || e)); }
    setBusy(false);
  };
  const discardChanges = () => {
    setDraft(structuredClone(current?.data || FINANCE_EXPENSES_2025));
    setDirty(false); setEditing(false);
  };
  const saveReference = async () => {
    const suggestion = `Expenses ${new Date().toLocaleDateString('en-ZA', { year: 'numeric', month: 'short' })}`;
    const name = window.prompt('Name for this reference (saved as a point-in-time copy):', suggestion);
    if (!name) return;
    setBusy(true);
    try { await createSnapshot({ name, data: draft }); }
    catch (e) { window.alert('Could not save reference: ' + (e?.message || e)); }
    setBusy(false);
  };
  const removeReference = async (id, name) => {
    if (!window.confirm(`Delete the reference "${name}"? This cannot be undone.`)) return;
    if (viewSnapshotId === id) setViewSnapshotId(null);
    try { await deleteSnapshot({ id }); } catch (e) { window.alert(String(e?.message || e)); }
  };

  const regionKeys = data ? (scope === 'combined' ? Object.keys(data) : [scope]) : [];
  const regionTotal = (rk) => data[rk].sections.reduce((s2, sec) => s2 + sec.items.reduce((a, it) => a + (Number(it[1]) || 0), 0), 0);
  const grand = data ? regionKeys.reduce((s2, rk) => s2 + regionTotal(rk), 0) : 0;
  const fmtWhen = (ts) => new Date(ts).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });

  const head = (
    <header className="statspage-viewhead">
      <div><h2>Expenses</h2><p>Fixed monthly expenses. Edit freely — save a reference first to keep a point-in-time copy.</p></div>
      <div className="webstats-controls">
        <div className="webstats-tabs">
          {[['combined', 'Combined'], ['gauteng', 'Gauteng'], ['capetown', 'Cape Town']].map(([k, l]) => (
            <button key={k} type="button" className={scope === k ? 'is-active' : ''} onClick={() => setScope(k)}>{l}</button>
          ))}
        </div>
        {!viewingSnapshot ? (editing
          ? <>
              <button className="primary-button" type="button" onClick={saveChanges} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</button>
              <button className="ghost-button" type="button" onClick={discardChanges} disabled={busy}>Cancel</button>
            </>
          : <>
              <button className="ghost-button" type="button" onClick={() => setEditing(true)} disabled={!data}>Edit</button>
              <button className="ghost-button" type="button" onClick={saveReference} disabled={!data || busy}>Save as reference</button>
            </>) : null}
      </div>
    </header>
  );

  if (!data) {
    return <div className="statspage-view">{head}<div className="webstats-empty">Loading expenses…</div></div>;
  }

  return <div className="statspage-view">
    {head}
    {viewingSnapshot ? <div className="finx-banner">
      <span>Viewing reference: <strong>{snapshot?.name || '…'}</strong>{snapshot ? ` (saved ${fmtWhen(snapshot.createdAt)})` : ''} — read-only.</span>
      <button className="ghost-button" type="button" onClick={() => setViewSnapshotId(null)}>Back to current</button>
    </div> : null}
    {snapshots?.length ? <div className="finx-history">
      <span className="finx-history-label">References:</span>
      {snapshots.map((s2) => (
        <span key={s2.id} className={`finx-hist-pill${viewSnapshotId === s2.id ? ' is-active' : ''}`}>
          <button type="button" className="finx-hist-open" onClick={() => setViewSnapshotId(viewSnapshotId === s2.id ? null : s2.id)} title={`Saved ${fmtWhen(s2.createdAt)} by ${s2.createdByEmail}`}>{s2.name}</button>
          <button type="button" className="finx-hist-del" aria-label={`Delete ${s2.name}`} onClick={() => removeReference(s2.id, s2.name)}>&times;</button>
        </span>
      ))}
    </div> : null}
    <div className="webstats-kpis finx-kpis">
      <div className="webstats-kpi is-highlight"><div className="webstats-kpi-val">{finR(grand)}</div><div className="webstats-kpi-label">Total monthly expenses{scope === 'combined' ? ' (combined)' : ''}</div></div>
      {(FINANCE_BREAKEVEN[scope] || []).map(([label, val]) => (
        <div className="webstats-kpi" key={label}><div className="webstats-kpi-val">{finR(val)}</div><div className="webstats-kpi-label">{label} turnover</div></div>
      ))}
    </div>
    {regionKeys.map((rk) => {
      const region = data[rk];
      return <div className="webstats-section" key={rk}>
        <h4>{region.label} <span>{finR(regionTotal(rk))} / month</span>
          {editing && !viewingSnapshot ? <button className="finx-add-cat" type="button" onClick={() => addSection(rk)}>+ Add category</button> : null}
        </h4>
        <div className="finx-grid">
          {region.sections.map((sec, si) => {
            const secTotal = sec.items.reduce((a, it) => a + (Number(it[1]) || 0), 0);
            return <div className="finx-card" key={si}>
              <div className="finx-card-head">
                {editing && !viewingSnapshot
                  ? <input className="finx-input finx-input-title" value={sec.title} onChange={(e) => renameSection(rk, si, e.target.value)} />
                  : <strong>{sec.title}</strong>}
                <span>{finR(secTotal)}</span>
                {editing && !viewingSnapshot ? <button className="finx-del" type="button" aria-label="Remove category" onClick={() => removeSection(rk, si)}>&times;</button> : null}
              </div>
              {sec.items.map((it, ii) => (
                editing && !viewingSnapshot
                  ? <div className="finx-row is-edit" key={ii}>
                      <input className="finx-input" value={it[0]} onChange={(e) => setItem(rk, si, ii, 'name', e.target.value)} />
                      <input className="finx-input finx-input-amount" inputMode="numeric" value={it[1]} onChange={(e) => setItem(rk, si, ii, 'amount', e.target.value)} />
                      <button className="finx-del" type="button" aria-label="Remove item" onClick={() => removeItem(rk, si, ii)}>&times;</button>
                    </div>
                  : <div className="finx-row" key={ii}><span>{it[0]}</span><span>{Number(it[1]) ? finR(it[1]) : '—'}</span></div>
              ))}
              {editing && !viewingSnapshot ? <button className="finx-add-item" type="button" onClick={() => addItem(rk, si)}>+ Add expense</button> : null}
            </div>;
          })}
        </div>
      </div>;
    })}
    {!viewingSnapshot && current && !current.exists && !dirty ? <p className="webstats-muted finx-note">Showing the 2025 figures from Uitgawes.xlsx — nothing saved to the database yet. Hit Edit &rarr; Save changes (or Save as reference) to persist them.</p> : null}
    {dirty ? <p className="webstats-muted finx-note">Unsaved changes — totals update live; hit Save changes to persist.</p> : null}
  </div>;
}

// ---- Finances: Directors remuneration ----
const DIRECTORS_SEED = {
  johan: { label: 'Johan Coetzee', items: [['Salary', 80000]], benefits: [] },
  stephan: { label: 'Stephan Swart', items: [['Salary', 80000]], benefits: [] },
};
const DIRECTORS_KEYS = ['johan', 'stephan'];
const directorFirstName = (label) => String(label || '').trim().split(/\s+/)[0] || label;
// Older saved data predates the "benefits" list - default it in rather than
// crash, without touching anything the director already has recorded.
function normalizeDirectorsData(raw) {
  const data = structuredClone(raw || DIRECTORS_SEED);
  DIRECTORS_KEYS.forEach((dk) => {
    if (!data[dk]) data[dk] = structuredClone(DIRECTORS_SEED[dk]);
    if (!Array.isArray(data[dk].items)) data[dk].items = [];
    if (!Array.isArray(data[dk].benefits)) data[dk].benefits = [];
  });
  return data;
}

function DirectorsView() {
  const current = useQuery(api.expenses.getDirectors, {});
  const saveDirectors = useMutation(api.expenses.saveDirectors);
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (current === undefined || draft !== null) return;
    setDraft(normalizeDirectorsData(current?.data));
    // eslint-disable-next-line
  }, [current]);

  const mutate = (fn) => setDraft((cur) => { const next = structuredClone(cur); fn(next); setDirty(true); return next; });
  // Amounts can go negative on purpose (e.g. a deduction) - rows highlight
  // red when they do, so no clamping here.
  const setItem = (dk, listKey, ii, field, value) => mutate((d) => {
    const item = d[dk][listKey][ii];
    if (field === 'name') item[0] = value;
    else item[1] = reportParseMoney(value);
  });
  const addItem = (dk, listKey) => mutate((d) => { d[dk][listKey].push(['New amount', 0]); });
  const removeItem = (dk, listKey, ii) => mutate((d) => { d[dk][listKey].splice(ii, 1); });
  const totalForList = (dk, listKey) => draft ? draft[dk][listKey].reduce((a, it) => a + (Number(it[1]) || 0), 0) : 0;
  const totalFor = (dk) => totalForList(dk, 'items') + totalForList(dk, 'benefits');

  const saveChanges = async () => {
    setBusy(true);
    try { await saveDirectors({ data: draft }); setDirty(false); setEditing(false); }
    catch (e) { window.alert('Could not save: ' + (e?.message || e)); }
    setBusy(false);
  };
  const discardChanges = () => { setDraft(normalizeDirectorsData(current?.data)); setDirty(false); setEditing(false); };

  const renderRows = (dk, listKey) => {
    const rows = draft[dk][listKey];
    if (!rows.length) return !editing ? <div className="finx-row"><span className="webstats-muted">None recorded.</span></div> : null;
    return rows.map((it, ii) => {
      const isNegative = Number(it[1]) < 0;
      return editing
        ? <div className={`finx-row is-edit${isNegative ? ' is-negative' : ''}`} key={ii}>
            <input className="finx-input" value={it[0]} onChange={(e) => setItem(dk, listKey, ii, 'name', e.target.value)} />
            <input className="finx-input finx-input-amount" inputMode="numeric" value={it[1]} onChange={(e) => setItem(dk, listKey, ii, 'amount', e.target.value)} />
            <button className="finx-del" type="button" aria-label="Remove" onClick={() => removeItem(dk, listKey, ii)}>&times;</button>
          </div>
        : <div className={`finx-row${isNegative ? ' is-negative' : ''}`} key={ii}><span>{it[0]}</span><span>{Number(it[1]) ? finR(it[1]) : '—'}</span></div>;
    });
  };

  return <div className="statspage-view">
    <header className="statspage-viewhead">
      <div><h2>Directors</h2><p>Remuneration per director — monthly amounts.</p></div>
      <div className="webstats-controls">
        {editing
          ? <>
              <button className="primary-button" type="button" onClick={saveChanges} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</button>
              <button className="ghost-button" type="button" onClick={discardChanges} disabled={busy}>Cancel</button>
            </>
          : <button className="ghost-button" type="button" onClick={() => setEditing(true)} disabled={!draft}>Edit</button>}
      </div>
    </header>
    {!draft ? <div className="webstats-empty">Loading&hellip;</div> : <>
      <div className="webstats-kpis finx-kpis">
        {DIRECTORS_KEYS.map((dk) => (
          <div className="webstats-kpi is-highlight" key={dk}>
            <div className="webstats-kpi-val">{finR(totalFor(dk))}</div>
            <div className="webstats-kpi-label">{draft[dk].label} — total</div>
          </div>
        ))}
      </div>
      <div className="finx-directors">
        {DIRECTORS_KEYS.map((dk) => (
          <div className="finx-card" key={dk}>
            <div className="finx-card-head"><strong>{draft[dk].label}</strong><span>{finR(totalForList(dk, 'items'))}</span></div>
            {renderRows(dk, 'items')}
            {editing ? <button className="finx-add-item" type="button" onClick={() => addItem(dk, 'items')}>+ Add amount</button> : null}

            <div className="finx-card-head finx-benefits-head"><strong>{directorFirstName(draft[dk].label)} additional benefits</strong><span>{finR(totalForList(dk, 'benefits'))}</span></div>
            {renderRows(dk, 'benefits')}
            {editing ? <button className="finx-add-item" type="button" onClick={() => addItem(dk, 'benefits')}>+ Add benefit</button> : null}
          </div>
        ))}
      </div>
      {dirty ? <p className="webstats-muted finx-note">Unsaved changes — totals update live; hit Save changes to persist.</p> : null}
    </>}
  </div>;
}

// ---- Finances: Employee salaries + bonuses per year ----
// Shown until the first save; after that the stored doc (salariesCurrent) wins.
const SALARIES_SEED = {
  years: {
    2025: [
      { name: 'TK', salary: '', bonus: 15000, note: 'R5 000 deducted - should have been R20 000' },
      { name: 'Tamika', salary: '', bonus: 7500, note: '' },
      { name: 'Nicole', salary: '', bonus: 13000, note: '' },
      { name: 'Tshepo', salary: '', bonus: 7000, note: '' },
      { name: 'Barbara', salary: '', bonus: 20000, note: '' },
      { name: 'KB', salary: '', bonus: 1500, note: '' },
      { name: 'Esther', salary: '', bonus: 17000, note: '' },
      { name: 'Andrea', salary: '', bonus: 0, note: '' },
    ],
  },
};
function normalizeSalariesData(raw) {
  const data = structuredClone(raw && raw.years ? raw : SALARIES_SEED);
  Object.keys(data.years).forEach((y) => {
    if (!Array.isArray(data.years[y])) data.years[y] = [];
    data.years[y] = data.years[y].map((r) => ({ name: r?.name || '', salary: r?.salary ?? '', bonus: r?.bonus ?? '', note: r?.note || '' }));
  });
  return data;
}
const salaryYears = (data) => Object.keys(data?.years || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
// Blank stays blank ("not filled in"), a typed 0 is a real R0.
const parseSalaryAmount = (value) => {
  const t = String(value ?? '').replace(/[^0-9.-]/g, '');
  if (t === '' || t === '-' || t === '.') return '';
  const n = Number(t);
  return Number.isFinite(n) ? n : '';
};
const salaryCell = (value) => (value === '' || value === null || value === undefined ? '—' : finR(Number(value) || 0));

function SalariesView() {
  const current = useQuery(api.expenses.getSalaries, {});
  const saveSalaries = useMutation(api.expenses.saveSalaries);
  const [draft, setDraft] = useState(null);
  const [year, setYear] = useState(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (current === undefined || draft !== null) return;
    const data = normalizeSalariesData(current?.data);
    setDraft(data);
    const ys = salaryYears(data);
    setYear(ys[ys.length - 1] ?? null);
    // eslint-disable-next-line
  }, [current]);

  const mutate = (fn) => setDraft((cur) => { const next = structuredClone(cur); fn(next); setDirty(true); return next; });
  const rows = draft && year !== null ? (draft.years[year] || []) : [];
  const setField = (i, field, value) => mutate((d) => {
    d.years[year][i][field] = (field === 'salary' || field === 'bonus') ? parseSalaryAmount(value) : value;
  });
  const addPerson = () => mutate((d) => { d.years[year].push({ name: 'New employee', salary: '', bonus: '', note: '' }); });
  const removePerson = (i) => mutate((d) => { d.years[year].splice(i, 1); });
  const addYear = () => {
    const ys = salaryYears(draft);
    const next = ys.length ? ys[ys.length - 1] + 1 : new Date().getFullYear();
    // New year starts with the same people and blank amounts.
    mutate((d) => { d.years[next] = (ys.length ? d.years[ys[ys.length - 1]] : []).map((r) => ({ name: r.name, salary: '', bonus: '', note: '' })); });
    setYear(next);
  };
  const removeYear = (y) => {
    if (!window.confirm(`Remove ${y} and all its salaries and bonuses?`)) return;
    mutate((d) => { delete d.years[y]; });
    const left = salaryYears(draft).filter((v) => v !== y);
    setYear(left[left.length - 1] ?? null);
  };

  const saveChanges = async () => {
    setBusy(true);
    try { await saveSalaries({ data: draft }); setDirty(false); setEditing(false); }
    catch (e) { window.alert('Could not save: ' + (e?.message || e)); }
    setBusy(false);
  };
  const discardChanges = () => {
    const data = normalizeSalariesData(current?.data);
    setDraft(data); setDirty(false); setEditing(false);
    const ys = salaryYears(data);
    if (!ys.includes(year)) setYear(ys[ys.length - 1] ?? null);
  };

  const sum = (field) => rows.reduce((a, r) => a + (Number(r[field]) || 0), 0);
  const years = draft ? salaryYears(draft) : [];

  return <div className="statspage-view">
    <header className="statspage-viewhead">
      <div><h2>Salaries</h2><p>Employee salaries and bonuses per year.</p></div>
      <div className="webstats-controls">
        {editing
          ? <>
              <button className="primary-button" type="button" onClick={saveChanges} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</button>
              <button className="ghost-button" type="button" onClick={discardChanges} disabled={busy}>Cancel</button>
            </>
          : <button className="ghost-button" type="button" onClick={() => setEditing(true)} disabled={!draft}>Edit</button>}
      </div>
    </header>
    {!draft ? <div className="webstats-empty">Loading&hellip;</div> : <>
      <div className="finx-history">
        <span className="finx-history-label">Year</span>
        {years.map((y) => (
          <span className={`finx-hist-pill${y === year ? ' is-active' : ''}`} key={y}>
            <button className="finx-hist-open" type="button" onClick={() => setYear(y)}>{y}</button>
            {editing ? <button className="finx-hist-del" type="button" aria-label={`Remove ${y}`} onClick={() => removeYear(y)}>&times;</button> : <span className="finx-hist-gap" />}
          </span>
        ))}
        {editing ? <button className="finx-add-cat" type="button" onClick={addYear}>+ Add {years.length ? years[years.length - 1] + 1 : new Date().getFullYear()}</button> : null}
        {!years.length && !editing ? <span className="webstats-muted">No years yet — click Edit to add one.</span> : null}
      </div>
      {year !== null ? <>
        <div className="webstats-kpis finx-kpis">
          <div className="webstats-kpi"><div className="webstats-kpi-val">{rows.some((r) => r.salary !== '') ? finR(sum('salary')) : '—'}</div><div className="webstats-kpi-label">Salaries {year}</div></div>
          <div className="webstats-kpi is-highlight"><div className="webstats-kpi-val">{finR(sum('bonus'))}</div><div className="webstats-kpi-label">Bonuses {year}</div></div>
          <div className="webstats-kpi"><div className="webstats-kpi-val">{rows.length}</div><div className="webstats-kpi-label">Employees</div></div>
        </div>
        <div className="webstats-section">
          <div className="ads-table-wrap"><table className="ads-table finx-table finx-salaries">
            <thead><tr><th>Employee</th><th>Salary</th><th>Bonus</th><th>Note</th>{editing ? <th aria-label="Remove" /> : null}</tr></thead>
            <tbody>
              {rows.map((r, i) => editing
                ? <tr key={i}>
                    <td><input className="finx-input" value={r.name} onChange={(e) => setField(i, 'name', e.target.value)} /></td>
                    <td><input className="finx-input finx-input-amount" inputMode="numeric" placeholder="—" value={r.salary} onChange={(e) => setField(i, 'salary', e.target.value)} /></td>
                    <td><input className="finx-input finx-input-amount" inputMode="numeric" placeholder="—" value={r.bonus} onChange={(e) => setField(i, 'bonus', e.target.value)} /></td>
                    <td><input className="finx-input" value={r.note} onChange={(e) => setField(i, 'note', e.target.value)} /></td>
                    <td><button className="finx-del" type="button" aria-label="Remove" onClick={() => removePerson(i)}>&times;</button></td>
                  </tr>
                : <tr key={i}><td>{r.name}</td><td>{salaryCell(r.salary)}</td><td>{salaryCell(r.bonus)}</td><td className="webstats-muted">{r.note}</td></tr>)}
              {!rows.length ? <tr><td colSpan={editing ? 5 : 4} className="webstats-muted">No employees for {year} yet.</td></tr> : null}
            </tbody>
            {rows.length ? <tfoot><tr><td><strong>Total</strong></td><td><strong>{rows.some((r) => r.salary !== '') ? finR(sum('salary')) : '—'}</strong></td><td><strong>{finR(sum('bonus'))}</strong></td><td />{editing ? <td /> : null}</tr></tfoot> : null}
          </table></div>
          {editing ? <button className="finx-add-item" type="button" onClick={addPerson}>+ Add employee</button> : null}
        </div>
      </> : null}
      {dirty ? <p className="webstats-muted finx-note">Unsaved changes — hit Save changes to keep them.</p> : null}
    </>}
  </div>;
}

// ---- Finances: Commission (TK) ----
// Ladder is stored in convex (commissionConfig) and editable in the UI.
// Turnover basis: "Package Only" on Gauteng events with status Completed or In Progress.
function tkCommissionFor(turnover, cfg) {
  if (!cfg || turnover < cfg.start) return 0;
  return cfg.amount * (Math.floor((turnover - cfg.start) / cfg.step) + 1);
}

function CommissionView({ reports }) {
  const year = reports?.year || new Date().getFullYear();
  const [yearEventRows, yearEventsLoad] = useResilientQuery(api.events.listByWorkspaceYear, { workspaceYear: year });
  const events = yearEventRows || [];
  const ladderCfg = useQuery(api.expenses.getCommissionConfig, {});
  const expensesCurrent = useQuery(api.expenses.getCurrent, {});
  const saveLadder = useMutation(api.expenses.saveCommissionConfig);
  const [editLadder, setEditLadder] = useState(false);
  const [ladderDraft, setLadderDraft] = useState(null);
  const cfg = ladderCfg || { start: 350000, step: 50000, amount: 2000 };

  const expensesData = expensesCurrent?.data || FINANCE_EXPENSES_2025;
  const gpExpenses = (expensesData.gauteng?.sections || []).reduce((s2, sec) => s2 + sec.items.reduce((a, it) => a + (Number(it[1]) || 0), 0), 0);

  const countsForCommission = (status) => {
    const s2 = String(status || '').trim().toLowerCase();
    return s2 === 'event completed' || s2 === 'completed' || s2 === 'in progress';
  };
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const rows = months.map((label, idx) => {
    const turnover = events.reduce((sum, event) => {
      if (!(event.branch || []).includes('GP')) return sum;
      if (!countsForCommission(event.status)) return sum;
      const d = new Date(`${event.date}T12:00:00`);
      if (!Number.isFinite(d.getTime()) || d.getMonth() !== idx || d.getFullYear() !== year) return sum;
      return sum + reportParseMoney(event.packageOnly);
    }, 0);
    return { label, turnover, commission: tkCommissionFor(turnover, cfg) };
  });
  const totalTurnover = rows.reduce((s2, r) => s2 + r.turnover, 0);
  const totalCommission = rows.reduce((s2, r) => s2 + r.commission, 0);

  const startLadderEdit = () => { setLadderDraft({ ...cfg }); setEditLadder(true); };
  const saveLadderEdit = async () => {
    try {
      await saveLadder({ start: Number(ladderDraft.start) || 0, step: Number(ladderDraft.step) || 0, amount: Number(ladderDraft.amount) || 0 });
      setEditLadder(false);
    } catch (e) { window.alert('Could not save ladder: ' + (e?.message || e)); }
  };
  const ladderField = (key, label) => (
    <label className="finx-ladder-field"><span>{label}</span>
      <input className="finx-input finx-input-amount" inputMode="numeric" value={ladderDraft?.[key] ?? ''} onChange={(e) => setLadderDraft((c) => ({ ...c, [key]: e.target.value.replace(/[^0-9]/g, '') }))} />
    </label>
  );

  const head = (
    <>
      <header className="statspage-viewhead">
        <div><h2>Commission — TK</h2><p>Gauteng &ldquo;Package Only&rdquo; turnover, Event Completed + In Progress events, {year}.</p></div>
      </header>
      <BoardLoadNotice loads={[yearEventsLoad]} />
    </>
  );
  // With no rows every figure below would read R0, which looks like a real result.
  if (yearEventRows === undefined && yearEventsLoad.failing) return <div className="statspage-view">{head}<div className="webstats-empty">Loading commission&hellip;</div></div>;

  return <div className="statspage-view">
    {head}
    <div className="webstats-kpis finx-kpis">
      <div className="webstats-kpi"><div className="webstats-kpi-val">{finR(totalTurnover)}</div><div className="webstats-kpi-label">GP Package-Only turnover {year}</div></div>
      <div className="webstats-kpi is-highlight"><div className="webstats-kpi-val">{finR(totalCommission)}</div><div className="webstats-kpi-label">TK commission {year}</div></div>
      <div className="webstats-kpi is-danger"><div className="webstats-kpi-val">{finR(gpExpenses)}</div><div className="webstats-kpi-label">GP monthly expenses</div></div>
    </div>
    <div className="webstats-section">
      <h4>Per month <span>{year}</span></h4>
      <div className="ads-table-wrap"><table className="ads-table finx-table">
        <thead><tr><th>Month</th><th>GP Package-Only turnover</th><th>Next step</th><th>TK commission</th></tr></thead>
        <tbody>{rows.map((r) => {
          const next = r.turnover >= cfg.start
            ? finR(cfg.start + cfg.step * (Math.floor((r.turnover - cfg.start) / cfg.step) + 1))
            : finR(cfg.start);
          return <tr key={r.label} className={r.commission ? '' : 'is-paused'}>
            <td>{r.label}</td><td>{finR(r.turnover)}</td><td>{next}</td>
            <td>{r.commission ? <strong>{finR(r.commission)}</strong> : '—'}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </div>
    <div className="webstats-section">
      <h4>The ladder
        {!editLadder ? <button className="finx-add-cat" type="button" onClick={startLadderEdit}>Edit ladder</button>
          : <span className="finx-ladder-edit">
              {ladderField('start', 'Starts at R')}
              {ladderField('step', 'Step R')}
              {ladderField('amount', 'Pays R per step')}
              <button className="primary-button" type="button" onClick={saveLadderEdit}>Save</button>
              <button className="ghost-button" type="button" onClick={() => setEditLadder(false)}>Cancel</button>
            </span>}
      </h4>
      <div className="finx-ladder">
        {Array.from({ length: 8 }, (_, i) => (
          <span className="finx-step" key={i}>{`R${Math.round((cfg.start + i * cfg.step) / 1000)}k → R${Math.round(((i + 1) * cfg.amount) / 1000)}k`}</span>
        ))}
        <span className="finx-step is-more">…continues +{finR(cfg.amount)} per {finR(cfg.step)}</span>
      </div>
    </div>
    <p className="webstats-muted finx-note">Counts events whose Branch includes GP with status Event Completed or In Progress; month taken from the event date. GP monthly expenses come from the Expenses page&apos;s Gauteng total (current saved figures).</p>
  </div>;
}

function TurnoverView({ isAdmin, turnover }) {
  const [drill, setDrill] = useState(null); // {year, monthIndex, monthLabel}
  if (!isAdmin || !turnover) {
    return (
      <div className="statspage-view">
        <header className="statspage-viewhead"><div><h2>Turnover Figures</h2></div></header>
        <div className="statspage-soon-panel"><div className="statspage-soon-badge">Restricted</div><p>Turnover figures are available to admins only.</p></div>
      </div>
    );
  }
  const { region, setRegion, regionOptions, netProfitPct, setNetProfitPct, rows, exportToExcel, isLoading, loadFailed, refresh } = turnover;
  const regionLabel = (regionOptions.find((o) => o.value === region) || {}).label || region;
  // While this year's figures are still coming from the server, the totals and
  // difference rows would be computed from history only - hide them and say so,
  // rather than showing a wrong number that later "jumps".
  const visibleRows = isLoading || loadFailed ? rows.filter((row) => !['totals', 'diff', 'diffPct'].includes(row.rowType || '')) : rows;
  return (
    <div className="statspage-view statspage-view-wide">
      <header className="statspage-viewhead"><div><h2>Turnover Figures</h2></div></header>
      {isLoading ? <div className="inline-loading turnover-loading" role="status"><span className="inline-spinner" aria-hidden="true" />Loading this year&rsquo;s figures and the totals&hellip; (older years are shown already)</div> : null}
      {loadFailed ? <div className="inline-loading turnover-loading" role="alert">This year&rsquo;s figures could not be loaded. Press Refresh to try again.</div> : null}
      {TURNOVER_LIVE_ONLY_REGIONS.some((option) => option.value === region) ? <div className="webstats-muted turnover-region-note">{regionLabel}: {TURNOVER_HISTORY_DATA.sections[region] ? 'earlier years from the KZN year-on-year stats sheet, this year' : 'this year only,'} from the Excl JC column on the board. Not included in Combined, which is Gauteng and Cape Town.</div> : null}
      <div className="turnover-sheet turnover-sheet-inpage">
        <div className="turnover-toolbar">
          <label>
            <span>Region</span>
            <CustomSelect value={region} options={regionOptions} onChange={setRegion} />
          </label>
          <label>
            <span>Nett profit %</span>
            <input className="turnover-profit-input" type="number" min="0" step="1" value={netProfitPct} onChange={(event) => setNetProfitPct(event.target.value)} />
          </label>
          <div className="modal-actions">
            {refresh ? <button className="ghost-button" type="button" onClick={refresh} disabled={isLoading}>{isLoading ? 'Refreshing...' : 'Refresh'}</button> : null}
            <button className="primary-button" type="button" onClick={() => void exportToExcel()}>Export to Excel</button>
          </div>
        </div>
        <div className="turnover-table-wrap">
          <div className="turnover-table turnover-table-header">
            <span>Year</span>
            {TURNOVER_HISTORY_DATA.months.map((month) => <span key={month}>{TURNOVER_MONTH_LABELS[month] || month}</span>)}
            <span>Total</span>
            <span>Growth %</span>
            <span>Growth R</span>
            <span>NETT PROF</span>
            <span>No Events</span>
          </div>
          {visibleRows.length ? visibleRows.map((row, rowIndex) => (
            <div className={`turnover-table turnover-table-row ${row.rowType === 'diff' ? 'is-diff-row' : ''} ${row.rowType === 'diffPct' ? 'is-diff-pct-row' : ''} ${row.rowType === 'totals' ? 'is-totals-row' : ''} ${rowIndex % 2 === 1 ? 'is-alt-row' : ''}`} key={row.key}>
              <span className="turnover-year-cell">{row.label}</span>
              {TURNOVER_HISTORY_DATA.months.map((month) => {
                const value = row.months[month];
                const monthClassNames = [
                  'turnover-value-cell',
                  row.rowType === 'diffPct' ? 'turnover-percent-cell' : '',
                  row.rowType === 'diff' && Number(value) < 0 ? 'is-negative' : '',
                  row.rowType === 'diffPct' && Number(value) > 0 ? 'is-positive' : '',
                  row.rowType === 'diffPct' && Number(value) < 0 ? 'is-negative' : '',
                  row.bestMonth === month ? 'is-row-best-month' : '',
                  row.bestEverMonth === month ? 'is-best-ever-month' : '',
                ].filter(Boolean).join(' ');
                const content = row.rowType === 'diffPct'
                  ? formatTurnoverGrowthPct(value)
                  : formatTurnoverCurrency(value);
                const monthIdx = TURNOVER_HISTORY_DATA.months.indexOf(month);
                const rowYear = Number(row.label);
                const drillable = !['diff', 'diffPct', 'totals'].includes(row.rowType || '')
                  && Number.isFinite(rowYear) && rowYear >= 2026
                  && !(rowYear === 2026 && monthIdx < 3);
                if (drillable) {
                  return <span
                    className={`${monthClassNames} is-drillable`} key={`${row.key}-${month}`} role="button" tabIndex={0}
                    title="Click for the booking build-up"
                    onClick={() => setDrill({ year: rowYear, monthIndex: monthIdx, monthLabel: TURNOVER_MONTH_LABELS[month] || month })}
                    onKeyDown={(e) => { if (e.key === 'Enter') setDrill({ year: rowYear, monthIndex: monthIdx, monthLabel: TURNOVER_MONTH_LABELS[month] || month }); }}
                  >{content}</span>;
                }
                return <span className={monthClassNames} key={`${row.key}-${month}`}>{content}</span>;
              })}
              <span className="turnover-value-cell turnover-total-cell">{formatTurnoverCurrency(row.total)}</span>
              <span className={`turnover-value-cell turnover-growth-cell ${row.rowType !== 'diffPct' && Number(row.growthPct) > 0 ? 'is-positive' : ''} ${row.rowType !== 'diffPct' && Number(row.growthPct) < 0 ? 'is-negative' : ''}`}>{row.rowType === 'diffPct' ? '' : row.growthPctDisplay}</span>
              <span className={`turnover-value-cell turnover-difference-cell ${Number(row.growthRand) < 0 ? 'is-negative' : ''}`}>{formatTurnoverCurrency(row.growthRand)}</span>
              <span className="turnover-value-cell turnover-nett-profit-cell">{formatTurnoverCurrency(row.nettProfit)}</span>
              <span className="turnover-value-cell turnover-no-events-cell">{row.noEvents ?? ''}</span>
            </div>
          )) : (
            <div className="empty-month">No turnover history for this selection yet.</div>
          )}
        </div>
      </div>
      <TurnoverMonthlyLineChart rows={rows} regionLabel={regionLabel} />
      <TurnoverProgressionChart rows={rows} regionLabel={regionLabel} />
      <TurnoverNettProgressionChart rows={rows} regionLabel={regionLabel} netProfitPct={netProfitPct} />
      {drill ? <BookingBuildupModal drill={drill} region={region} regionLabel={regionLabel} onClose={() => setDrill(null)} /> : null}
    </div>
  );
}

// Shared geometry/axis helpers for the turnover line charts below. Fixed
// pixel size (not width:100%) so they don't blow up on a wide/27" screen -
// see App.css .turnover-linechart-svg.
const TURNOVER_CHART_WIDTH = 760;
const TURNOVER_CHART_HEIGHT = 220;
const TURNOVER_CHART_PAD = { left: 52, right: 14, top: 14, bottom: 26 };
const TURNOVER_LINECHART_COLORS = ['#2f73e6', '#a9b7d1']; // [current year, previous year]

function formatTurnoverAxisK(value) {
  if (!value) return '0';
  return `${Math.round(value / 1000).toLocaleString('en-ZA')}k`;
}
// Running-total charts reach the millions, where "10 000k" is hard to read.
function formatTurnoverAxisM(value) {
  if (!value) return '0';
  return `${Number((value / 1000000).toFixed(2))}M`;
}
// Round gridlines up to a whole number of `step`, e.g. 100k steps so a
// combined-region chart peaking around 870k shows lines at 0/100k/.../900k.
function turnoverAxisTicks(maxValue, step) {
  const top = Math.max(step, Math.ceil(maxValue / step) * step);
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  return ticks;
}
// A per-month chart and a cumulative (much larger) one need different
// gridline spacing - pick a "nice" round step so neither ends up with 2
// lines or 60 of them.
function chooseTurnoverAxisStep(maxValue) {
  const niceSteps = [50000, 100000, 200000, 250000, 500000, 1000000, 2000000, 2500000, 5000000, 10000000];
  const target = Math.max(1, maxValue) / 6;
  return niceSteps.find((step) => step >= target) || niceSteps[niceSteps.length - 1];
}
function TurnoverAxisGrid({ ticks, yFor, padLeft, chartWidth, padRight, formatTick = formatTurnoverAxisK }) {
  return ticks.map((tick) => {
    const y = yFor(tick);
    return (
      <g key={tick}>
        <line x1={padLeft} x2={chartWidth - padRight} y1={y} y2={y} className="turnover-linechart-grid" />
        <text x={padLeft - 6} y={y + 3} textAnchor="end" className="turnover-linechart-axislabel">{formatTick(tick)}</text>
      </g>
    );
  });
}

// The two series every turnover chart below shares: the last two year rows
// of the SAME region-filtered `rows` the table above renders (so the region
// picker applies automatically - no separate fetch). `rows` also carries
// trailing summary rows (Difference/diffPct/Totals), so pick the year rows
// first. The previous year always runs Jan-Dec; the current year stops at
// the current month. `cumulative` = running total for the year; `ratio`
// scales every month (used for nett profit).
function buildTurnoverChartSeries(rows, { cumulative = false, ratio = 1 } = {}) {
  const yearRows = (rows || []).filter((row) => row.rowType === 'year');
  const lastTwo = yearRows.slice(-2);
  if (lastTwo.length < 2) return null;
  const months = TURNOVER_HISTORY_DATA.months;
  const currentYear = new Date().getFullYear();
  const currentMonthIndex = new Date().getMonth();
  return lastTwo.map((row) => {
    const isCurrent = Number(row.label) === currentYear;
    const monthCount = isCurrent ? currentMonthIndex + 1 : months.length;
    let running = 0;
    const values = months.slice(0, monthCount).map((month) => {
      const value = (Number(row.months?.[month]) || 0) * ratio;
      running += value;
      return cumulative ? running : value;
    });
    return { label: row.label, isCurrent, values };
  });
}

// One two-year line chart (inline SVG, no library). Hovering anywhere in a
// month's column - including on a dot - shows both years' figures for that
// month plus the difference. `axisStep` fixes the gridline spacing; omit it
// to auto-pick a round step for the data's size.
function TurnoverTwoYearLineChart({ title, subtitle, ariaLabel, series, axisStep, formatTick }) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const months = TURNOVER_HISTORY_DATA.months;
  const heading = <h4>{title} <span>{subtitle}</span></h4>;

  if (!series) {
    return (
      <div className="webstats-section turnover-linechart-section">
        {heading}
        <div className="webstats-muted">No previous year to compare with for this region yet.</div>
      </div>
    );
  }

  const maxValue = Math.max(1, ...series.flatMap((s) => s.values));
  const ticks = turnoverAxisTicks(maxValue, axisStep || chooseTurnoverAxisStep(maxValue));
  const axisMax = ticks[ticks.length - 1];

  const width = TURNOVER_CHART_WIDTH;
  const height = TURNOVER_CHART_HEIGHT;
  const { left: padLeft, right: padRight, top: padTop, bottom: padBottom } = TURNOVER_CHART_PAD;
  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const band = plotWidth / (months.length - 1);
  const xFor = (i) => padLeft + i * band;
  const yFor = (value) => padTop + plotHeight - (value / axisMax) * plotHeight;
  const colorFor = (s) => (s.isCurrent ? TURNOVER_LINECHART_COLORS[0] : TURNOVER_LINECHART_COLORS[1]);
  const money = (value) => `R ${formatTurnoverCurrency(value)}`;

  let tip = null;
  if (hoverIndex !== null) {
    const current = series.find((s) => s.isCurrent) || series[series.length - 1];
    const previous = series.find((s) => s !== current);
    const tipRows = [current, previous].filter(Boolean);
    const curValue = current?.values[hoverIndex];
    const prevValue = previous?.values[hoverIndex];
    const hasBoth = curValue !== undefined && prevValue !== undefined;
    const diff = hasBoth ? curValue - prevValue : null;
    const diffPct = hasBoth && prevValue ? (diff / prevValue) * 100 : null;
    const tipWidth = 164;
    const lineHeight = 14;
    const tipHeight = 22 + lineHeight * tipRows.length + (hasBoth ? lineHeight + 2 : 0);
    const x = xFor(hoverIndex);
    const tipX = x + 10 + tipWidth > width - padRight ? x - 10 - tipWidth : x + 10;
    const tipY = padTop + 2;
    tip = (
      <g pointerEvents="none">
        <line x1={x} x2={x} y1={padTop} y2={padTop + plotHeight} className="turnover-linechart-guide" />
        {series.map((s) => (s.values[hoverIndex] === undefined ? null : (
          <circle key={s.label} cx={x} cy={yFor(s.values[hoverIndex])} r="4.5" fill={colorFor(s)} className="turnover-linechart-dot-hover" />
        )))}
        <rect x={tipX} y={tipY} width={tipWidth} height={tipHeight} rx="6" className="turnover-linechart-tip-bg" />
        <text x={tipX + 10} y={tipY + 15} className="turnover-linechart-tip-title">{months[hoverIndex]}</text>
        {tipRows.map((s, row) => {
          const value = s.values[hoverIndex];
          const y = tipY + 30 + row * lineHeight;
          return (
            <g key={s.label}>
              <circle cx={tipX + 13} cy={y - 3.5} r="3" fill={colorFor(s)} />
              <text x={tipX + 22} y={y} className="turnover-linechart-tip-row">{s.label}</text>
              <text x={tipX + tipWidth - 10} y={y} textAnchor="end" className="turnover-linechart-tip-row">{value === undefined ? '—' : money(value)}</text>
            </g>
          );
        })}
        {hasBoth ? (
          <text x={tipX + tipWidth - 10} y={tipY + 32 + tipRows.length * lineHeight} textAnchor="end" className="turnover-linechart-tip-diff" fill={diff >= 0 ? '#16a34a' : '#ef4444'}>
            {`${diff >= 0 ? '+' : '−'}${money(Math.abs(diff))}${diffPct === null ? '' : ` (${diff >= 0 ? '+' : '−'}${Math.abs(diffPct).toFixed(1)}%)`}`}
          </text>
        ) : null}
      </g>
    );
  }

  return (
    <div className="webstats-section turnover-linechart-section">
      {heading}
      <svg viewBox={`0 0 ${width} ${height}`} className="turnover-linechart-svg" role="img" aria-label={ariaLabel} onMouseLeave={() => setHoverIndex(null)}>
        <TurnoverAxisGrid ticks={ticks} yFor={yFor} padLeft={padLeft} chartWidth={width} padRight={padRight} formatTick={formatTick} />
        {series.map((s) => (
          <polyline
            key={s.label}
            points={s.values.map((value, i) => `${xFor(i)},${yFor(value)}`).join(' ')}
            fill="none"
            stroke={colorFor(s)}
            strokeWidth="2"
          />
        ))}
        {series.map((s) => s.values.map((value, i) => (
          <circle key={`${s.label}-${i}`} cx={xFor(i)} cy={yFor(value)} r="2.5" fill={colorFor(s)} />
        )))}
        {months.map((month, i) => (
          <text key={month} x={xFor(i)} y={height - 6} textAnchor="middle" className="turnover-linechart-month">{month}</text>
        ))}
        {months.map((month, i) => (
          <rect
            key={`hit-${month}`}
            x={xFor(i) - band / 2}
            y={padTop}
            width={band}
            height={plotHeight}
            className="turnover-linechart-hit"
            onMouseEnter={() => setHoverIndex(i)}
            onClick={() => setHoverIndex((cur) => (cur === i ? null : i))}
          />
        ))}
        {tip}
      </svg>
      <div className="report-legend">
        {series.map((s) => (
          <span className="report-legend-item" key={s.label}><i style={{ background: colorFor(s) }} />{s.label}</span>
        ))}
      </div>
    </div>
  );
}

function TurnoverMonthlyLineChart({ rows, regionLabel }) {
  return (
    <TurnoverTwoYearLineChart
      title="Monthly turnover"
      subtitle={`last 2 years${regionLabel ? ` · ${regionLabel}` : ''}`}
      ariaLabel="Monthly turnover, last 2 years"
      series={buildTurnoverChartSeries(rows)}
      axisStep={100000}
    />
  );
}

function TurnoverProgressionChart({ rows, regionLabel }) {
  return (
    <TurnoverTwoYearLineChart
      title="Year progression (turnover)"
      subtitle={`running total, last 2 years${regionLabel ? ` · ${regionLabel}` : ''}`}
      ariaLabel="Cumulative turnover progression, last 2 years"
      series={buildTurnoverChartSeries(rows, { cumulative: true })}
      formatTick={formatTurnoverAxisM}
    />
  );
}

// Running total of each month's turnover x the Nett profit % set at the top
// of this page - no other fields (expenses etc.) go into it.
function TurnoverNettProgressionChart({ rows, regionLabel, netProfitPct }) {
  const ratio = parseTurnoverNetProfitPct(netProfitPct);
  return (
    <TurnoverTwoYearLineChart
      title="Year progression (nett profit)"
      subtitle={`running total of turnover × ${Math.round(ratio * 100)}% nett profit${regionLabel ? ` · ${regionLabel}` : ''}`}
      ariaLabel="Cumulative nett profit progression, last 2 years"
      series={buildTurnoverChartSeries(rows, { cumulative: true, ratio })}
      formatTick={formatTurnoverAxisM}
    />
  );
}

// Popup: how a month's confirmed bookings built up over time (click a month
// cell on the Turnover Figures table). Honors the same region filter.
function BookingBuildupModal({ drill, region, regionLabel, onClose }) {
  const data = useQuery(api.bookingStats.monthDrilldown, { workspaceYear: drill.year, monthIndex: drill.monthIndex, region });
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const R = (n) => 'R ' + Math.round(n || 0).toLocaleString('en-ZA');
  return <div className="bkdrill-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="bkdrill" role="dialog" aria-modal="true">
      <header className="bkdrill-head">
        <div>
          <h3>{drill.monthLabel} {drill.year} — booking build-up</h3>
          <p>{regionLabel} · confirmed = first moved to In Progress · amounts = Excl JC</p>
        </div>
        <button className="ghost-button" type="button" onClick={onClose}>Close</button>
      </header>
      {!data ? <div className="webstats-empty">Crunching the timeline…</div> : <>
        <div className="webstats-kpis bkdrill-kpis">
          <div className="webstats-kpi is-highlight"><div className="webstats-kpi-val">{data.baseline.count}</div><div className="webstats-kpi-label">Confirmed before 1 {data.month} · {R(data.baseline.amount)}</div></div>
          <div className="webstats-kpi"><div className="webstats-kpi-val">{data.total.count - data.baseline.count - data.after.count}</div><div className="webstats-kpi-label">Added during {data.month} · {R(data.total.amount - data.baseline.amount - data.after.amount)}</div></div>
          <div className="webstats-kpi"><div className="webstats-kpi-val">{data.total.count}</div><div className="webstats-kpi-label">Total bookings · {R(data.total.amount)}</div></div>
          <div className="webstats-kpi"><div className="webstats-kpi-val">{data.medianLeadDays}d</div><div className="webstats-kpi-label">Median lead time (advance bookings)</div></div>
        </div>
        <div className="webstats-section">
          <h4>Week by week</h4>
          <div className="ads-table-wrap"><table className="ads-table">
            <thead><tr><th>Confirmed</th><th>Bookings</th><th>Value (Excl JC)</th></tr></thead>
            <tbody>
              <tr><td>Before 1 {data.month}</td><td>{data.baseline.count}</td><td>{R(data.baseline.amount)}</td></tr>
              {data.weeks.map((w) => {
                // A dash only while the week is still running (or still to come);
                // once it is over, an empty week is a real 0.
                const stillOpen = !w.count && Number.isFinite(w.endsAt) && Date.now() < w.endsAt;
                return <tr key={w.label} className={stillOpen ? 'is-paused' : ''}><td>Week {w.label}</td><td>{stillOpen ? '—' : w.count}</td><td>{stillOpen ? '—' : R(w.amount)}</td></tr>;
              })}
              {data.after.count ? <tr><td>After {data.month} ended</td><td>{data.after.count}</td><td>{R(data.after.amount)}</td></tr> : null}
            </tbody>
          </table></div>
        </div>
        <div className="webstats-section">
          <h4>How far in advance</h4>
          <div className="finx-ladder">
            {data.leadBuckets.map(([label, n, amt]) => <span className={`finx-step${label.startsWith('At/after') ? ' is-atafter' : ''}`} key={label}>{label}: {n} · {R(amt)}</span>)}
          </div>
        </div>
        <p className="webstats-muted finx-note">Data quality: {data.quality.exact} exact · {data.quality.heuristic} estimated from old logs (last change assumed = Event Completed, the one before = In Progress) · {data.quality.created} added after the event (creation date used). Multi-day duplicate days legitimately carry R0. &ldquo;At/after the event&rdquo; = status only confirmed on/after the event date (admin catch-up or retro-added) — not real last-minute bookings.</p>
      </>}
    </div>
  </div>;
}

// GA4 website traffic (visits / pages / sources / countries / conversions).
function WebsiteStatsView({ isAdmin, connectUrl, openConnect }) {
  const runStats = useAction(api.ga4.getWebsiteStats);
  const [byPeriod, setByPeriod] = useState({});
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState('last7');
  const [saOnly, setSaOnly] = useState(false);
  const [showQuoteDays, setShowQuoteDays] = useState(false);
  // Durable count of quotes actually submitted FROM the website (bumped at submit
  // time in websiteStats, before the event's status is ever changed).
  const websiteQuoteStats = useQuery(api.websiteStats.getWebsiteStats, {});
  const quoteRequests = useMemo(() => {
    const days = websiteQuoteStats?.days || [];
    const zaDay = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
    const today = zaDay(0);
    const start = period === 'today' ? today : period === 'last30' ? zaDay(29) : period === 'launch' ? SITE_LAUNCH_DATE : zaDay(6);
    return days.filter((d) => d.date >= start && d.date <= today).reduce((sum, d) => sum + (d.quotes || 0), 0);
  }, [websiteQuoteStats, period]);
  // Website-created quote line items (day-2/day-3 duplicates excluded) that
  // reached Event Completed, bucketed by the day they were MARKED completed
  // (not submitted, not the event date - completion is often logged days
  // after the event itself). "Last 7 days" here means "closed in the last
  // 7 days".
  const websiteQuoteConversions = useQuery(api.websiteStats.getQuoteConversions, {});
  const quoteConversions = useMemo(() => {
    const days = websiteQuoteConversions?.days || [];
    const zaDay = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
    const today = zaDay(0);
    const start = period === 'today' ? today : period === 'last30' ? zaDay(29) : period === 'launch' ? SITE_LAUNCH_DATE : zaDay(6);
    return days.filter((d) => d.date >= start && d.date <= today).reduce((sum, d) => sum + (d.count || 0), 0);
  }, [websiteQuoteConversions, period]);

  // One block per day in the selected period (incl. zero-count days), oldest -> newest,
  // for the "Quote requests per day" popup. today=1 block, 7d=7, 30d=30, launch=since new site.
  const quoteDayList = useMemo(() => {
    const zaDay = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
    const today = zaDay(0);
    let startOffset;
    if (period === 'today') startOffset = 0;
    else if (period === 'last30') startOffset = 29;
    else if (period === 'launch') startOffset = Math.max(0, Math.round((new Date(today + 'T00:00:00') - new Date(SITE_LAUNCH_DATE + 'T00:00:00')) / 86400000));
    else startOffset = 6; // last7
    const counts = Object.fromEntries((websiteQuoteStats?.days || []).map((r) => [r.date, r.quotes || 0]));
    return Array.from({ length: startOffset + 1 }, (_, i) => {
      const date = zaDay(startOffset - i);
      return { date, count: counts[date] || 0, isToday: date === today };
    });
  }, [websiteQuoteStats, period]);

  const load = useCallback(async (p, sa, force) => {
    const meta = STATS_PERIODS.find((x) => x[0] === p) || STATS_PERIODS[1];
    const key = `${p}${sa ? '|sa' : ''}`;
    setPeriod(p);
    if (!force && byPeriod[key] && !byPeriod[key].error) return;
    setLoading(true);
    try {
      const res = await runStats({ ...meta[2], country: sa ? 'South Africa' : undefined });
      setByPeriod((cur) => ({ ...cur, [key]: res }));
    } catch (e) {
      setByPeriod((cur) => ({ ...cur, [key]: { error: 'load_failed', detail: String(e?.message || e) } }));
    }
    setLoading(false);
  }, [runStats, byPeriod]);

  const toggleSa = (v) => { setSaOnly(v); void load(period, v, false); };
  useEffect(() => { void load('last7', false, false); /* eslint-disable-next-line */ }, []);

  const data = byPeriod[`${period}${saOnly ? '|sa' : ''}`];
  const meta = STATS_PERIODS.find((x) => x[0] === period) || STATS_PERIODS[1];
  const periodLabel = meta[3];
  const cur = data && data.kpi;
  const maxDaily = data?.daily?.length ? Math.max(...data.daily.map((d) => d.sessions), 1) : 1;
  const maxPage = data?.topPages?.length ? Math.max(...data.topPages.map((p) => p.views), 1) : 1;
  const maxSrc = data?.sources?.length ? Math.max(...data.sources.map((s) => s.sessions), 1) : 1;
  const maxCountry = data?.countries?.length ? Math.max(...data.countries.map((c) => c.sessions), 1) : 1;
  const maxBranch = data?.branchPages?.length ? Math.max(...data.branchPages.map((b) => b.sessions), 1) : 1;

  const head = (
    <header className="statspage-viewhead">
      <div><h2>Website Stats</h2><p>Live visitor activity from Google Analytics.</p></div>
      <div className="webstats-controls">
        <div className="webstats-tabs">
          {STATS_PERIODS.map(([k, l]) => (
            <button key={k} type="button" className={period === k ? 'is-active' : ''} onClick={() => void load(k, saOnly, false)}>{l}</button>
          ))}
        </div>
        <label className="webstats-sa" title="Show only visits from South Africa">
          <input type="checkbox" checked={saOnly} onChange={(e) => toggleSa(e.target.checked)} />
          <span>South Africa only</span>
        </label>
      </div>
    </header>
  );

  let inner;
  if (loading && !data) {
    inner = <div className="webstats-empty">Loading your website stats…</div>;
  } else if (data && data.connected === false) {
    inner = <div className="webstats-empty">
      <p>Connect Google Analytics to see live website stats here.</p>
      {isAdmin ? <><button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Connect Google Analytics</button>
        <p className="webstats-muted">Approve in the Google popup, then come back and hit Refresh.</p></>
        : <p className="webstats-muted">Ask an admin to connect Google Analytics.</p>}
      <button className="ghost-button" type="button" onClick={() => void load(period, saOnly, true)}>Refresh</button>
    </div>;
  } else if (data && data.error === 'reauth_needed') {
    inner = <div className="webstats-empty">
      <p>The Google Analytics connection expired &mdash; reconnect to refresh the data.</p>
      {isAdmin ? <button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Reconnect</button> : <p className="webstats-muted">Ask an admin to reconnect.</p>}
      <button className="ghost-button" type="button" onClick={() => void load(period, saOnly, true)}>Refresh</button>
    </div>;
  } else if (data && data.error) {
    inner = <div className="webstats-empty"><p>Couldn&apos;t load stats.</p><p className="webstats-muted">{data.detail}</p><button className="ghost-button" type="button" onClick={() => void load(period, saOnly, true)}>Retry</button></div>;
  } else if (data && cur) {
    const kpis = [
      ['Visits', cur.sessions],
      ['Visitors', cur.users],
      ['Page views', cur.pageviews],
      ['Avg. time', fmtDur(cur.avgEngagementSec)],
      ['Quote Requests', quoteRequests, 'Actual quote forms submitted from the website — counted at submit time in your backend, before any status change. This is the true number.'],
      ['Website Quote Conversions', quoteConversions, 'Website-submitted quotes (not day-2/day-3 duplicates) that reached Event Completed, grouped by the day they were marked completed — not when submitted, and not the event date.'],
    ];
    inner = <div className={`webstats${loading ? ' is-refetching' : ''}`}>
      <div className="webstats-kpis">
        {kpis.map(([label, val, tip]) => {
          const isQuotes = label === 'Quote Requests';
          return <div
            className={`webstats-kpi${isQuotes ? ' is-highlight is-clickable' : ''}`}
            key={label}
            title={isQuotes ? 'Click for the day-by-day breakdown' : (tip || '')}
            role={isQuotes ? 'button' : undefined}
            tabIndex={isQuotes ? 0 : undefined}
            onClick={isQuotes ? () => setShowQuoteDays(true) : undefined}
            onKeyDown={isQuotes ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowQuoteDays(true); } } : undefined}
          >
            <div className="webstats-kpi-val">{typeof val === 'number' ? val.toLocaleString() : val}</div>
            <div className="webstats-kpi-label">{label}{isQuotes ? <span className="webstats-kpi-hint"> · daily ▾</span> : null}</div>
          </div>;
        })}
      </div>
      <div className="webstats-section">
        <h4>{data.trendMode === 'hourly' ? 'Visits by hour' : 'Daily visits'} <span>{periodLabel}</span></h4>
        <div className="webstats-bars">
          {data.daily.map((d, i) => {
            // Thin labels on dense views (e.g. 24 hourly / 30 daily bars) so they never crowd.
            const labelEvery = data.daily.length <= 12 ? 1 : Math.ceil(data.daily.length / 8);
            const showLabel = i % labelEvery === 0 || i === data.daily.length - 1;
            return <div className="webstats-bar" key={d.label + i} title={`${d.label} - ${d.sessions} visits`}>
              <div className="webstats-bar-track">
                <div className="webstats-bar-fill" style={{ height: `${Math.max(3, (d.sessions / maxDaily) * 100)}%` }}>
                  {d.sessions ? <span className="webstats-bar-count">{d.sessions.toLocaleString()}</span> : null}
                </div>
              </div>
              <span className="webstats-bar-label">{showLabel ? d.label : ''}</span>
            </div>;
          })}
        </div>
      </div>
      <div className="webstats-cols">
        <div className="webstats-section">
          <h4>Top pages <span>{periodLabel}</span></h4>
          {data.topPages.length ? data.topPages.map((p) => <div className="webstats-row" key={p.path}><div className="webstats-row-head"><span className="webstats-row-label" title={p.path}>{p.path}</span><span className="webstats-row-val">{p.views.toLocaleString()}</span></div><div className="webstats-track"><span style={{ width: `${(p.views / maxPage) * 100}%` }} /></div></div>) : <div className="webstats-muted">No data yet.</div>}
        </div>
        <div className="webstats-section">
          <h4>Where visitors come from <span>{periodLabel}</span></h4>
          {data.sources.length ? data.sources.map((s) => <div className="webstats-row" key={s.channel}><div className="webstats-row-head"><span className="webstats-row-label">{s.channel}</span><span className="webstats-row-val">{s.sessions.toLocaleString()}</span></div><div className="webstats-track"><span className="is-src" style={{ width: `${(s.sessions / maxSrc) * 100}%` }} /></div></div>) : <div className="webstats-muted">No data yet.</div>}
        </div>
      </div>
      {data.countries?.length || data.branchPages?.length ? <div className="webstats-cols">
        {data.countries?.length ? <div className="webstats-section">
          <h4>By country <span>{periodLabel}</span></h4>
          {data.countries.map((c) => <div className="webstats-row" key={c.country}><div className="webstats-row-head"><span className="webstats-row-label">{c.country}</span><span className="webstats-row-val">{c.sessions.toLocaleString()}</span></div><div className="webstats-track"><span className="is-country" style={{ width: `${(c.sessions / maxCountry) * 100}%` }} /></div></div>)}
        </div> : null}
        {data.branchPages?.length ? <div className="webstats-section">
          <h4>By branch page <span>{periodLabel}</span></h4>
          {data.branchPages.map((b) => <div className="webstats-row" key={b.slug}><div className="webstats-row-head"><span className="webstats-row-label">{b.label}</span><span className="webstats-row-val">{b.sessions.toLocaleString()}</span></div><div className="webstats-track"><span className="is-country" style={{ width: `${(b.sessions / maxBranch) * 100}%` }} /></div></div>)}
        </div> : null}
      </div> : null}
      {data.conversionsByEvent?.length ? <div className="webstats-section">
        <h4>Conversions <span>{periodLabel}</span></h4>
        <div className="webstats-conv">{data.conversionsByEvent.map((c) => <div key={c.event} className="webstats-conv-item"><strong>{c.count.toLocaleString()}</strong><span>{CONV_LABELS[c.event] || c.event}</span></div>)}</div>
      </div> : null}
      <div className="webstats-foot">
        <span>Google Analytics{data.fetchedAt ? ` - updated ${new Date(data.fetchedAt).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
        <button className="ghost-button" type="button" onClick={() => void load(period, saOnly, true)} disabled={loading}>{loading ? 'Refreshing...' : 'Refresh'}</button>
      </div>
    </div>;
  }

  const blockDow = (ds) => new Date(ds + 'T12:00:00').toLocaleDateString('en-ZA', { weekday: 'short' });
  const blockDate = (ds) => new Date(ds + 'T12:00:00').toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
  const maxQuoteDay = Math.max(1, ...quoteDayList.map((d) => d.count));
  const quoteDaysModal = showQuoteDays ? (
    <ModalShell title="Quote requests per day" onClose={() => setShowQuoteDays(false)} panelClassName="quote-days-modal-panel">
      <div className="quote-days">
        <div className="quote-days-summary"><strong>{quoteRequests.toLocaleString()}</strong> quote request{quoteRequests === 1 ? '' : 's'} &middot; <span>{periodLabel}</span> &middot; {quoteDayList.length} day{quoteDayList.length === 1 ? '' : 's'}</div>
        <div className={`quote-days-grid${quoteDayList.length <= 1 ? ' is-single' : ''}`}>
          {quoteDayList.map((d) => {
            const ratio = d.count > 0 ? 0.4 + 0.55 * (d.count / maxQuoteDay) : 0;
            return <div key={d.date} className={`quote-day${d.count > 0 ? ' has-quotes' : ''}${d.isToday ? ' is-today' : ''}`} style={d.count > 0 ? { background: `rgba(34,197,94,${ratio.toFixed(3)})` } : undefined} title={`${blockDate(d.date)} — ${d.count} quote${d.count === 1 ? '' : 's'}`}>
              <span className="quote-day-dow">{blockDow(d.date)}</span>
              <span className="quote-day-num">{d.count}</span>
              <span className="quote-day-date">{blockDate(d.date)}</span>
            </div>;
          })}
        </div>
        <div className="quote-days-legend"><span className="quote-days-legend-item"><i className="quote-days-swatch is-today-swatch" /> Today</span><span className="quote-days-legend-item"><i className="quote-days-swatch is-quote-swatch" /> Quote received (darker = more)</span></div>
      </div>
    </ModalShell>
  ) : null;

  return <div className="statspage-view">{head}{inner}{quoteDaysModal}</div>;
}

// Google Search Console — rankings and search terms, with its own date ranges.
function SeoStatsView({ isAdmin, connectUrl, openConnect }) {
  const runSeo = useAction(api.ga4.getSeoStats);
  const [byPeriod, setByPeriod] = useState({});
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState('28d');

  const load = useCallback(async (p, force) => {
    setPeriod(p);
    if (!force && byPeriod[p] && !byPeriod[p].error) return;
    setLoading(true);
    const r = seoRange(p);
    try {
      const res = await runSeo({ startDate: r.startDate, endDate: r.endDate });
      setByPeriod((cur) => ({ ...cur, [p]: res }));
    } catch (e) {
      setByPeriod((cur) => ({ ...cur, [p]: { error: 'load_failed', detail: String(e?.message || e) } }));
    }
    setLoading(false);
  }, [runSeo, byPeriod]);

  useEffect(() => { void load('28d', false); /* eslint-disable-next-line */ }, []);

  const seo = byPeriod[period];
  const periodLabel = seoRange(period).label;
  const tabs = (
    <div className="webstats-tabs">
      {SEO_PERIODS.map(([k, l]) => <button key={k} type="button" className={period === k ? 'is-active' : ''} onClick={() => void load(k, false)}>{l}</button>)}
    </div>
  );
  const head = (
    <header className="statspage-viewhead">
      <div><h2>SEO Stats</h2><p>Where you rank on Google and how it&apos;s moving. Search Console data is ~2 days delayed.</p></div>
      {tabs}
    </header>
  );

  let inner;
  if (loading && !seo) {
    inner = <div className="webstats-empty">Loading search rankings…</div>;
  } else if (seo && seo.needsSeoScope) {
    inner = <div className="webstats-empty"><p>SEO rankings need one extra Google permission (Search Console).</p>
      {isAdmin ? <button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Reconnect to enable SEO</button>
        : <p className="webstats-muted">Ask an admin to reconnect Google.</p>}
      <button className="ghost-button" type="button" onClick={() => void load(period, true)}>Refresh</button></div>;
  } else if (seo && seo.connected === false) {
    inner = <div className="webstats-empty"><p>Connect Google to see search rankings here.</p>
      {isAdmin ? <button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Connect Google</button> : <p className="webstats-muted">Ask an admin to connect Google.</p>}</div>;
  } else if (seo && seo.noProperty) {
    inner = <div className="webstats-empty"><p className="webstats-muted">No Search Console property found for this Google account. Add &amp; verify selfiebox.co.za in Search Console, then Refresh.</p>
      <button className="ghost-button" type="button" onClick={() => void load(period, true)}>Refresh</button></div>;
  } else if (seo && (seo.error || !seo.totals)) {
    inner = <div className="webstats-empty"><p>Couldn&apos;t load SEO data{seo.detail ? ` (${seo.detail})` : ''}.</p><button className="ghost-button" type="button" onClick={() => void load(period, true)}>Retry</button></div>;
  } else if (seo && seo.totals) {
    const t = seo.totals;
    const maxQ = seo.queries?.length ? Math.max(...seo.queries.map((q) => q.impressions), 1) : 1;
    const maxP = seo.pages?.length ? Math.max(...seo.pages.map((p) => p.clicks), 1) : 1;
    inner = <div className={`webseo${loading ? ' is-refetching' : ''}`}>
      <div className="webseo-kpis">
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{t.clicks.toLocaleString()}</strong><DeltaBadge value={t.clicksDelta} /></div><span>Clicks from Google</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{t.impressions.toLocaleString()}</strong><DeltaBadge value={t.impressionsDelta} /></div><span>Times shown</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{fmtPos(t.position)}</strong><DeltaBadge value={t.positionDelta} invert digits={1} /></div><span>Avg. position</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{fmtPct(t.ctr)}</strong><DeltaBadge value={t.ctrDelta * 100} digits={1} suffix="%" /></div><span>Click rate</span></div>
      </div>
      <div className="webstats-section">
        <h4>Search terms <span>{periodLabel}</span></h4>
        {seo.queries?.length ? <div className="webseo-queries">
          <div className="webseo-q-head"><span>Search term</span><span className="webseo-q-pos">Position</span><span className="webseo-q-move">Movement</span></div>
          {seo.queries.map((q) => <div className="webseo-q" key={q.query}>
            <span className="webseo-q-term" title={q.query}>{q.query}<em className="webseo-q-clicks">{q.clicks} clicks · {q.impressions.toLocaleString()} shown</em>
              <span className="webseo-q-track"><span style={{ width: `${(q.impressions / maxQ) * 100}%` }} /></span></span>
            <span className="webseo-q-pos">{fmtPos(q.position)}</span>
            <span className="webseo-q-move"><DeltaBadge value={q.positionDelta} invert digits={1} /></span>
          </div>)}
        </div> : <div className="webstats-muted">No search terms recorded yet.</div>}
      </div>
      {seo.pages?.length ? <div className="webstats-section">
        <h4>Top landing pages <span>{periodLabel}</span></h4>
        {seo.pages.map((p) => <div className="webstats-row" key={p.page}><div className="webstats-row-head"><span className="webstats-row-label" title={p.page}>{prettyDomain(p.page) || p.page}</span><span className="webstats-row-val">{p.clicks.toLocaleString()} clicks · pos {fmtPos(p.position)}</span></div><div className="webstats-track"><span style={{ width: `${(p.clicks / maxP) * 100}%` }} /></div></div>)}
      </div> : null}
      <div className="webstats-foot">
        <span>Google Search Console{seo.property ? ` · ${prettyDomain(seo.property)}` : ''}{seo.range ? ` · ${fmtGaDate(seo.range.start.replace(/-/g, ''))}–${fmtGaDate(seo.range.end.replace(/-/g, ''))}` : ''}</span>
        <button className="ghost-button" type="button" onClick={() => void load(period, true)} disabled={loading}>{loading ? 'Refreshing...' : 'Refresh'}</button>
      </div>
    </div>;
  }

  return <div className="statspage-view">{head}{inner}</div>;
}

/* ============================ REPORTING ============================ */
// Shared helpers + primitives for the Information & Reporting pages
// (General now; Clients / Attendants reuse these next).
const REPORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const REPORT_STATUS_ORDER = ['Web Request', 'Quote Sent', 'In Progress', 'Event Completed', 'Multi Day', 'Postponed', 'Refunded', 'No response', 'Cancelled', 'Rejected'];
const REPORT_FEATURES = [
  { key: 'gsAi', label: 'G / AI', get: (e) => String(e.gsAi || '').trim() !== '' },
  { key: 'digitalOnly', label: 'Digital Only', get: (e) => e.digitalOnly === true },
  { key: 'vinyl', label: 'Vinyl', get: (e) => String(e.vinyl || '').trim() !== '' },
  { key: 'imagesSent', label: 'Images sent', get: (e) => String(e.imagesSent || '').trim() !== '' },
  { key: 'snappic', label: 'Snappic', get: (e) => String(e.snappic || '').trim() !== '' },
  { key: 'packageOnly', label: 'Package only', get: (e) => String(e.packageOnly || '').trim() !== '' },
];
const REPORT_DATE_PRESETS = [['all', 'Full year'], ['q1', 'Q1'], ['q2', 'Q2'], ['q3', 'Q3'], ['q4', 'Q4'], ['custom', 'Custom']];

function reportParseMoney(raw) {
  if (raw == null || Array.isArray(raw)) return 0;
  const n = parseFloat(String(raw).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
function reportPctChange(cur, prev) {
  if (!prev) return null;
  return ((cur - prev) / prev) * 100;
}
function reportResolveMoneyKey(customColumns) {
  const cols = customColumns || [];
  const match = cols.find((c) => { const l = (c.label || '').toLowerCase(); return c.type === 'number' && l.includes('excl') && l.includes('jc'); })
    || cols.find((c) => { const l = (c.label || '').toLowerCase(); return l.includes('excl') && l.includes('jc'); });
  return match ? match.key : null;
}
function reportFmtRand(v) { return `R${Math.round(v || 0).toLocaleString('en-ZA')}`; }
function reportRangeFor(key, year) {
  if (key === 'q1') return { start: `${year}-01-01`, end: `${year}-03-31`, label: `Q1 ${year}` };
  if (key === 'q2') return { start: `${year}-04-01`, end: `${year}-06-30`, label: `Q2 ${year}` };
  if (key === 'q3') return { start: `${year}-07-01`, end: `${year}-09-30`, label: `Q3 ${year}` };
  if (key === 'q4') return { start: `${year}-10-01`, end: `${year}-12-31`, label: `Q4 ${year}` };
  return { start: `${year}-01-01`, end: `${year}-12-31`, label: `all of ${year}` };
}
function reportShiftYear(range) {
  const shift = (iso) => { const parts = String(iso).split('-'); return `${Number(parts[0]) - 1}-${parts[1]}-${parts[2]}`; };
  return { start: shift(range.start), end: shift(range.end), label: range.label };
}
function reportWeekWindows() {
  const today = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const monday = new Date(today); monday.setDate(monday.getDate() - ((today.getDay() + 6) % 7));
  const lastMonday = new Date(monday); lastMonday.setDate(lastMonday.getDate() - 7);
  const sunday = new Date(monday); sunday.setDate(sunday.getDate() + 6);
  const lastSunday = new Date(lastMonday); lastSunday.setDate(lastSunday.getDate() + 6);
  return { thisWeek: { start: iso(monday), end: iso(sunday) }, lastWeek: { start: iso(lastMonday), end: iso(lastSunday) } };
}

// Region (branch) multi-select dropdown reused across every report.
function ReportMultiSelect({ options, value, onChange, allLabel = 'All regions' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  const toggle = (v) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const summary = !value.length ? allLabel : value.length === 1 ? (options.find((o) => o.value === value[0])?.label || value[0]) : `${value.length} regions`;
  return (
    <div className={`report-multiselect${open ? ' is-open' : ''}`} ref={ref}>
      <button type="button" className="report-ms-trigger" onClick={() => setOpen((o) => !o)}>
        <span>{summary}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <div className="report-ms-menu">
          <button type="button" className="report-ms-all" onClick={() => onChange([])}>All regions</button>
          {options.map((o) => (
            <label className="report-ms-option filter-option" key={o.value}>
              <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.color ? <span className="report-ms-swatch" style={{ background: o.color }} /> : null}
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Inline SVG donut: segments = [{label,value,color}].
function ReportDonut({ segments, centerValue, centerLabel }) {
  const total = segments.reduce((s, x) => s + (x.value || 0), 0);
  const R = 54, C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <div className="report-donut">
      <svg viewBox="0 0 140 140" aria-hidden="true">
        <circle cx="70" cy="70" r={R} fill="none" stroke="var(--panel-alt)" strokeWidth="15" />
        {total > 0 ? segments.map((seg, i) => {
          const dash = (seg.value / total) * C;
          const node = <circle key={i} cx="70" cy="70" r={R} fill="none" stroke={seg.color} strokeWidth="15" strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)" strokeLinecap="butt" />;
          offset += dash;
          return node;
        }) : null}
        <text x="70" y="68" textAnchor="middle" className="report-donut-num">{centerValue}</text>
        <text x="70" y="86" textAnchor="middle" className="report-donut-lbl">{centerLabel}</text>
      </svg>
    </div>
  );
}

// Shared filter bar (region + date range + custom dates). Returns nothing itself;
// each report composes it with its own extra controls.
function ReportFilterBar({ regionOptions, regionSel, setRegionSel, rangeKey, setRangeKey, custom, setCustom, children }) {
  return (
    <div className="report-filterbar">
      <ReportMultiSelect options={regionOptions} value={regionSel} onChange={setRegionSel} />
      <div className="webstats-tabs report-range-tabs">
        {REPORT_DATE_PRESETS.map(([k, l]) => (
          <button key={k} type="button" className={rangeKey === k ? 'is-active' : ''} onClick={() => setRangeKey(k)}>{l}</button>
        ))}
      </div>
      {rangeKey === 'custom' ? (
        <div className="report-custom-dates">
          <input type="date" value={custom.start} onChange={(e) => setCustom((c) => ({ ...c, start: e.target.value }))} />
          <span>to</span>
          <input type="date" value={custom.end} onChange={(e) => setCustom((c) => ({ ...c, end: e.target.value }))} />
        </div>
      ) : null}
      {children}
    </div>
  );
}

// General business overview: KPIs (YoY), week-over-week, unit + feature usage, trends.
// ---------- Response Times report ----------
function formatDurationMs(ms) {
  if (!Number.isFinite(ms)) return '-';
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 1) return 'under a minute';
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) return `${totalHours}h ${totalMinutes % 60}m`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours ? `${days}d ${hours}h` : `${days}d`;
}
function formatStampSA(ms) {
  if (!Number.isFinite(ms)) return '-';
  return new Date(ms).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function monthKeySA(ms) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit' }).format(new Date(ms));
  return parts; // 'YYYY-MM'
}
function summarizeDurations(items) {
  const values = items.map((item) => item.ms).sort((a, b) => a - b);
  const count = values.length;
  if (!count) return { count: 0, medianMs: null, averageMs: null, minMs: null, maxMs: null };
  const mid = Math.floor(count / 2);
  const medianMs = count % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
  return { count, medianMs, averageMs: Math.round(values.reduce((s, v) => s + v, 0) / count), minMs: values[0], maxMs: values[count - 1] };
}
const RESPONSE_TIME_SECTIONS = [
  { key: 'createdToQuote', title: 'Request → Quote sent', blurb: 'From the moment the event was created (website request, or the row was added) until its status first became Quote Sent.', from: 'Created', to: 'Quote sent', showSource: true },
  { key: 'quoteToInProgress', title: 'Quote sent → In Progress', blurb: 'How long the client took to confirm after the quote went out.', from: 'Quote sent', to: 'In Progress' },
  { key: 'inProgressToInvoice', title: 'In Progress → Invoice uploaded', blurb: 'From confirmation until the first invoice PDF (INV…) was uploaded to the event.', from: 'In Progress', to: 'Invoice uploaded' },
  { key: 'quoteToCancelled', title: 'Quote sent → Cancelled', blurb: 'How long quotes stayed open before they were cancelled.', from: 'Quote sent', to: 'Cancelled' },
  { key: 'eventToCompleted', title: 'Event day → Event Completed', blurb: 'From the start of the event day until the status was set to Event Completed.', from: 'Event day', to: 'Completed' },
];
function ResponseTimeRows({ def, items }) {
  return (
    <table className="rt-table">
      <thead><tr><th>Event</th><th>Event date</th><th>Branch</th><th>{def.from}</th><th>{def.to}</th><th>Time taken</th>{def.showSource ? <th>Source</th> : null}</tr></thead>
      <tbody>
        {items.map((item) => (
          <tr key={`${item.eventKey}-${item.toAt}`}>
            <td className="rt-name" title={item.name}>{item.name}</td>
            <td>{item.date ? formatDateDisplay(item.date) : '-'}</td>
            <td>{(item.branch || []).join(', ') || '-'}</td>
            <td>{formatStampSA(item.fromAt)}</td>
            <td>{formatStampSA(item.toAt)}</td>
            <td className="rt-dur">{formatDurationMs(item.ms)}</td>
            {def.showSource ? <td>{item.source === 'website' ? 'Website' : 'Manual'}{item.handledBy ? ` · ${item.handledBy}` : ''}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
function ResponseTimeSection({ def, data }) {
  const [showMore, setShowMore] = useState(false);
  const [openMonth, setOpenMonth] = useState('');
  const items = useMemo(() => data?.items || [], [data]);
  const months = useMemo(() => {
    const groups = new Map();
    items.forEach((item) => {
      const key = monthKeySA(item.fromAt);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    return Array.from(groups.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([key, list]) => ({ key, label: new Date(`${key}-01T12:00:00Z`).toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' }), items: list, ...summarizeDurations(list) }));
  }, [items]);
  const latest = items.slice(0, 10);
  // Website requests and hand-added rows behave very differently (a row added
  // by staff is usually marked Quote Sent within a minute), so show them apart.
  const bySource = useMemo(() => (def.showSource ? {
    website: summarizeDurations(items.filter((item) => item.source === 'website')),
    manual: summarizeDurations(items.filter((item) => item.source === 'manual')),
  } : null), [def.showSource, items]);
  return (
    <section className="rt-section">
      <div className="rt-section-head">
        <div><h3>{def.title}</h3><p className="webstats-muted">{def.blurb}</p></div>
        {items.length > 10 || months.length > 1 ? <button type="button" className="ghost-button" onClick={() => setShowMore((v) => !v)}>{showMore ? 'Show last 10' : 'More (per month)'}</button> : null}
      </div>
      <div className="webseo-kpis report-kpis-5 rt-kpis">
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{data?.count ?? 0}</strong></div><span>Events measured</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{formatDurationMs(data?.medianMs)}</strong></div><span>Typical (median)</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{formatDurationMs(data?.averageMs)}</strong></div><span>Average</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{formatDurationMs(data?.minMs)}</strong></div><span>Fastest</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{formatDurationMs(data?.maxMs)}</strong></div><span>Slowest</span></div>
      </div>
      {bySource && items.length ? (
        <div className="rt-split">
          <div><strong>Website requests</strong> {bySource.website.count} · typical {formatDurationMs(bySource.website.medianMs)} · average {formatDurationMs(bySource.website.averageMs)} · slowest {formatDurationMs(bySource.website.maxMs)}</div>
          <div><strong>Rows added by staff</strong> {bySource.manual.count} · typical {formatDurationMs(bySource.manual.medianMs)} · average {formatDurationMs(bySource.manual.averageMs)}</div>
        </div>
      ) : null}
      {!items.length ? <div className="webstats-muted rt-empty">Nothing measured yet for this year.</div> : null}
      {items.length && !showMore ? <><p className="report-caption">Last 10, newest first.</p><div className="rt-table-wrap"><ResponseTimeRows def={def} items={latest} /></div></> : null}
      {items.length && showMore ? (
        <div className="rt-table-wrap">
          <table className="rt-table rt-month-table">
            <thead><tr><th>Month ({def.from.toLowerCase()})</th><th>Events</th><th>Typical (median)</th><th>Average</th><th>Fastest</th><th>Slowest</th><th></th></tr></thead>
            <tbody>
              {months.map((month) => (
                <React.Fragment key={month.key}>
                  <tr className={`rt-month-row${openMonth === month.key ? ' is-open' : ''}`} onClick={() => setOpenMonth((cur) => (cur === month.key ? '' : month.key))}>
                    <td>{month.label}</td><td>{month.count}</td><td className="rt-dur">{formatDurationMs(month.medianMs)}</td><td>{formatDurationMs(month.averageMs)}</td><td>{formatDurationMs(month.minMs)}</td><td>{formatDurationMs(month.maxMs)}</td><td className="rt-month-toggle">{openMonth === month.key ? 'Hide' : 'Show events'}</td>
                  </tr>
                  {openMonth === month.key ? <tr className="rt-month-detail"><td colSpan={7}><ResponseTimeRows def={def} items={month.items} /></td></tr> : null}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
function ResponseTimesReportView({ reports }) {
  const { year, canAccess } = reports;
  // Fetched once per open / year / Refresh, not a live subscription: a full
  // year scan that re-ran on every board save while this page sat open.
  const convex = useConvex();
  const [loaded, setLoaded] = useState({ year: null, data: undefined, error: '' });
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    if (!canAccess) return undefined;
    let cancelled = false;
    setLoading(true);
    convex.query(api.responseTimes.get, { workspaceYear: year })
      .then((result) => { if (!cancelled) setLoaded({ year, data: result, error: '' }); })
      .catch((error) => { if (!cancelled) setLoaded((current) => ({ year, data: current.year === year ? current.data : undefined, error: String(error?.message || error) })); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [convex, canAccess, year, refreshKey]);
  const data = loaded.year === year ? loaded.data : undefined;
  const loadError = loaded.year === year ? loaded.error : '';
  const head = (
    <header className="statspage-viewhead"><div><h2>Response Times</h2><p className="webstats-muted">How long each step takes for {year} events. Calendar time, nights and weekends included. Each section shows the last 10; &ldquo;More&rdquo; breaks the year down per month.</p></div>{canAccess ? <div className="webstats-controls"><button className="ghost-button" type="button" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>{loading ? 'Refreshing...' : 'Refresh'}</button></div> : null}</header>
  );
  if (data === undefined && loadError) {
    return <div className="statspage-view">{head}<div className="webstats-empty"><p>Couldn&apos;t load response times.</p><p className="webstats-muted">{loadError}</p><button className="ghost-button" type="button" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>Retry</button></div></div>;
  }
  if (data === undefined) {
    return <div className="statspage-view">{head}<div className="inline-loading" role="status"><span className="inline-spinner" aria-hidden="true" />Loading response times&hellip;</div></div>;
  }
  if (!data) {
    return <div className="statspage-view">{head}<div className="webstats-empty">Response times are not available for your account.</div></div>;
  }
  const { coverage, excluded } = data;
  const notes = [];
  if (coverage.events) notes.push(`${coverage.withTimeline} of ${coverage.events} events have a status history${coverage.earliestTimeline ? ` (recorded since ${formatStampSA(coverage.earliestTimeline)})` : ''}.`);
  if (excluded.createdAsQuoteSent) notes.push(`${excluded.createdAsQuoteSent} events were created already as Quote Sent, so there is no request-to-quote time for them.`);
  if (excluded.invoiceBeforeInProgress) notes.push(`${excluded.invoiceBeforeInProgress} events had the invoice uploaded before they were marked In Progress.`);
  if (excluded.completedBeforeEventDay) notes.push(`${excluded.completedBeforeEventDay} events were marked completed before the event day.`);
  notes.push(loadError ? `Refresh failed (${loadError}); showing figures from ${formatStampSA(data.generatedAt)}.` : `Figures as of ${formatStampSA(data.generatedAt)}; Refresh to update.`);
  return (
    <div className="statspage-view">
      {head}
      {notes.length ? <p className="report-caption">{notes.join(' ')}</p> : null}
      {RESPONSE_TIME_SECTIONS.map((def) => <ResponseTimeSection key={def.key} def={def} data={data.sections[def.key]} />)}
    </div>
  );
}

function GeneralReportView({ reports }) {
  const { year, canAccess, branchOptions, productFullNames, productStyles, statusStyles, customColumns } = reports;
  const [curEvents, curLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year } : 'skip');
  const [prevEvents, prevLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year - 1 } : 'skip');
  const classifications = useQuery(api.bookings.listClassifications, canAccess ? {} : 'skip');

  const [regionSel, setRegionSel] = useState([]);
  const [rangeKey, setRangeKey] = useState('all');
  const [custom, setCustom] = useState({ start: '', end: '' });
  const [topN, setTopN] = useState(8);

  const moneyKey = useMemo(() => reportResolveMoneyKey(customColumns), [customColumns]);
  const regionOptions = useMemo(() => (branchOptions || []).map((o) => ({ value: o.abbreviation, label: o.fullName || o.abbreviation, color: o.color })), [branchOptions]);
  const range = useMemo(() => (rangeKey === 'custom'
    ? { start: custom.start || `${year}-01-01`, end: custom.end || `${year}-12-31`, label: 'custom range' }
    : reportRangeFor(rangeKey, year)), [rangeKey, custom, year]);
  const prevRange = useMemo(() => reportShiftYear(range), [range]);

  const inRegion = useCallback((e) => !regionSel.length || (e.branch || []).some((b) => regionSel.includes(b)), [regionSel]);
  const money = useCallback((e) => (moneyKey ? reportParseMoney((e.customFields || {})[moneyKey]) : 0), [moneyKey]);
  const inWin = (e, win) => e.date && e.date >= win.start && e.date <= win.end;

  const curF = useMemo(() => (curEvents || []).filter((e) => inRegion(e) && inWin(e, range)), [curEvents, inRegion, range]);
  const prevF = useMemo(() => (prevEvents || []).filter((e) => inRegion(e) && inWin(e, prevRange)), [prevEvents, inRegion, prevRange]);

  const loading = curEvents === undefined || prevEvents === undefined;

  const kpi = useMemo(() => {
    const isReal = (e) => !['Cancelled', 'Rejected', 'No response'].includes(e.status);
    // The website-created line item for a booking, not a day-2/day-3 duplicate
    // of it, that made it all the way to Event Completed.
    const isWebConversion = (e) => e.isWebsiteQuote && !e.duplicatedFromEventKey && e.status === 'Event Completed';
    const build = (arr) => ({
      quotes: arr.filter((e) => e.status === 'Quote Sent').length,
      inProgress: arr.filter((e) => e.status === 'In Progress').length,
      completed: arr.filter((e) => e.status === 'Event Completed').length,
      total: arr.filter(isReal).length,
      revenue: arr.filter((e) => e.status === 'Event Completed' || e.status === 'In Progress').reduce((s, e) => s + money(e), 0),
      webConversions: arr.filter(isWebConversion).length,
    });
    const cur = build(curF), prev = build(prevF);
    const conv = (b) => (b.quotes ? (b.completed / b.quotes) * 100 : 0);
    return { cur, prev, convCur: conv(cur), convPrev: conv(prev) };
  }, [curF, prevF, money]);

  const week = useMemo(() => {
    const w = reportWeekWindows();
    const base = (curEvents || []).filter(inRegion);
    const tally = (win) => ({
      created: base.filter((e) => inWin(e, win)).length,
      completed: base.filter((e) => e.status === 'Event Completed' && inWin(e, win)).length,
      quotes: base.filter((e) => e.status === 'Quote Sent' && inWin(e, win)).length,
    });
    return { thisWeek: tally(w.thisWeek), lastWeek: tally(w.lastWeek), windows: w };
  }, [curEvents, inRegion]);

  const trend = useMemo(() => {
    const bucket = (arr) => { const out = Array(12).fill(0); arr.forEach((e) => { if (e.date) { const m = new Date(e.date).getMonth(); if (m >= 0 && m < 12) out[m] += 1; } }); return out; };
    const cur = bucket((curEvents || []).filter(inRegion));
    const prev = bucket((prevEvents || []).filter(inRegion));
    return { cur, prev, max: Math.max(1, ...cur, ...prev) };
  }, [curEvents, prevEvents, inRegion]);

  // Website quote success rate per month, grouped by the EVENT's own date
  // (not when the quote was submitted, not when it was marked completed) -
  // "the 45 website quotes for August" means 45 events dated in August,
  // regardless of when they came in. Always the full year (ignores the
  // range picker above) since the whole point is comparing months.
  // exVat (manually entered) wins over exVatAuto (auto-extracted from an
  // uploaded quote/invoice PDF, see documentNumbers.js) - same "manual
  // override, else auto-detected" precedence as the board's own document
  // upload flow, which only ever fills exVatAuto and leaves exVat for staff.
  const quoteValue = useCallback((e) => reportParseMoney(e.exVat) || reportParseMoney(e.exVatAuto), []);

  const webConvByMonth = useMemo(() => {
    const base = (curEvents || []).filter(inRegion).filter((e) => e.isWebsiteQuote && !e.duplicatedFromEventKey);
    return REPORT_MONTHS.map((label, i) => {
      const inMonth = base.filter((e) => e.date && new Date(e.date).getMonth() === i);
      const completedEvents = inMonth.filter((e) => e.status === 'Event Completed');
      const completed = completedEvents.length;
      const completedValue = completedEvents.reduce((s, e) => s + quoteValue(e), 0);
      return { label, total: inMonth.length, completed, rate: inMonth.length ? (completed / inMonth.length) * 100 : null, completedValue };
    });
  }, [curEvents, inRegion, quoteValue]);

  const units = useMemo(() => {
    const events = new Map(); const deployed = new Map();
    curF.forEach((e) => {
      (e.products || []).forEach((abbr) => {
        events.set(abbr, (events.get(abbr) || 0) + 1);
        const qty = Number((e.productQuantities || {})[abbr]) || 1;
        deployed.set(abbr, (deployed.get(abbr) || 0) + qty);
      });
    });
    const rows = Array.from(events.keys()).map((abbr) => ({ abbr, label: productFullNames[abbr] || abbr, events: events.get(abbr) || 0, deployed: deployed.get(abbr) || 0, color: (productStyles[abbr] || {}).background }));
    rows.sort((a, b) => b.events - a.events || b.deployed - a.deployed);
    return { rows, maxEvents: Math.max(1, ...rows.map((r) => r.events)), maxDeployed: Math.max(1, ...rows.map((r) => r.deployed)) };
  }, [curF, productFullNames, productStyles]);

  const features = useMemo(() => {
    const total = curF.length || 1;
    const gsAiUsed = curF.filter((e) => String(e.gsAi || '').trim() !== '').length;
    return {
      total: curF.length,
      gsAiUsed,
      rows: REPORT_FEATURES.map((f) => { const count = curF.filter(f.get).length; return { key: f.key, label: f.label, count, pct: Math.round((count / total) * 100) }; }).sort((a, b) => b.count - a.count),
    };
  }, [curF]);

  const statusDist = useMemo(() => {
    const counts = {}; curF.forEach((e) => { counts[e.status] = (counts[e.status] || 0) + 1; });
    const rows = REPORT_STATUS_ORDER.filter((s) => counts[s]).map((s) => ({ status: s, count: counts[s], color: (statusStyles[s] || {}).background || '#94a3b8' }));
    const total = curF.length || 1;
    return { rows: rows.map((r) => ({ ...r, pct: Math.round((r.count / total) * 100) })), total: curF.length };
  }, [curF, statusStyles]);

  const corp = useMemo(() => {
    const cls = new Map();
    (classifications || []).forEach((r) => { const s = (r.customerType || '').toLowerCase(); cls.set(r.eventKey, s.includes('corporate') ? 'Corporate' : s.includes('private') ? 'Private' : 'Unclassified'); });
    const out = { Corporate: 0, Private: 0, Unclassified: 0 };
    curF.forEach((e) => { out[cls.get(e.id) || 'Unclassified'] += 1; });
    return out;
  }, [curF, classifications]);

  const head = (
    <>
      <header className="statspage-viewhead report-head">
        <div><h2>General</h2><p>Business overview across events, revenue and features &mdash; {year}.</p></div>
      </header>
      <BoardLoadNotice loads={[curLoad, prevLoad]} />
    </>
  );

  if (loading) return <div className="statspage-view statspage-view-wide">{head}<div className="webstats-empty">Loading your reports&hellip;</div></div>;

  const kc = kpi.cur, kp = kpi.prev;
  const wt = week.thisWeek, wl = week.lastWeek;

  return (
    <div className="statspage-view statspage-view-wide report-view">
      {head}
      <ReportFilterBar regionOptions={regionOptions} regionSel={regionSel} setRegionSel={setRegionSel} rangeKey={rangeKey} setRangeKey={setRangeKey} custom={custom} setCustom={setCustom}>
        <label className="report-slider">
          <span>Top {topN}</span>
          <input type="range" min="5" max="20" value={topN} onChange={(e) => setTopN(Number(e.target.value))} />
        </label>
      </ReportFilterBar>

      <div className="webseo-kpis report-kpis">
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kc.quotes.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kc.quotes, kp.quotes)} suffix="%" /></div><span>Quotes sent</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kc.inProgress.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kc.inProgress, kp.inProgress)} suffix="%" /></div><span>In progress</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kc.completed.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kc.completed, kp.completed)} suffix="%" /></div><span>Completed</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kc.total.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kc.total, kp.total)} suffix="%" /></div><span>Total events</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong title={reportFmtRand(kc.revenue)}>{reportFmtRand(kc.revenue)}</strong><DeltaBadge value={reportPctChange(kc.revenue, kp.revenue)} suffix="%" /></div><span>Revenue (Excl JC)</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kpi.convCur.toFixed(0)}%</strong><DeltaBadge value={kpi.convCur - kpi.convPrev} digits={1} suffix="pp" /></div><span>Quote &rarr; done</span></div>
        <div className="webseo-kpi" title="Website-created line items (not duplicated multi-day copies) that reached Event Completed"><div className="webseo-kpi-top"><strong>{kc.webConversions.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kc.webConversions, kp.webConversions)} suffix="%" /></div><span>Website quote conversions</span></div>
      </div>
      <div className="report-caption">vs the same period last year ({prevRange.start.slice(0, 4)}) &middot; {range.label}{regionSel.length ? ` · ${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : ' · all regions'}</div>

      <div className="webstats-section report-week">
        <h4>This week vs last week <span>{week.windows.thisWeek.start} &ndash; {week.windows.thisWeek.end}</span></h4>
        <div className="webstats-conv">
          <div className="webstats-conv-item"><strong>{wt.created}</strong><DeltaBadge value={reportPctChange(wt.created, wl.created)} suffix="%" /><span>Events dated</span></div>
          <div className="webstats-conv-item"><strong>{wt.completed}</strong><DeltaBadge value={reportPctChange(wt.completed, wl.completed)} suffix="%" /><span>Completed</span></div>
          <div className="webstats-conv-item"><strong>{wt.quotes}</strong><DeltaBadge value={reportPctChange(wt.quotes, wl.quotes)} suffix="%" /><span>Quotes sent</span></div>
        </div>
      </div>

      <div className="webstats-section">
        <h4>Events over time <span>{year} vs {year - 1} &middot; full year, all regions{regionSel.length ? ' (filtered)' : ''}</span></h4>
        <div className="report-trend">
          {REPORT_MONTHS.map((m, i) => (
            <div className="report-trend-col" key={m} title={`${m}: ${trend.cur[i]} (${year}) · ${trend.prev[i]} (${year - 1})`}>
              <div className="report-trend-bars">
                <span className="report-trend-bar is-prev" style={{ height: `${(trend.prev[i] / trend.max) * 100}%` }} />
                <span className="report-trend-bar is-cur" style={{ height: `${(trend.cur[i] / trend.max) * 100}%` }} />
              </div>
              <span className="report-trend-lbl">{m}</span>
            </div>
          ))}
        </div>
        <div className="report-legend"><span className="report-legend-item"><i className="is-cur" />{year}</span><span className="report-legend-item"><i className="is-prev" />{year - 1}</span></div>
      </div>

      <div className="webstats-section">
        <h4>Website quote success rate by month <span>{year} &middot; by event date, all regions{regionSel.length ? ' (filtered)' : ''}</span></h4>
        <div className="report-table is-monthly">
          <div className="report-tr report-thead">
            <span className="report-th">Month</span>
            <span className="report-th">Website quotes</span>
            <span className="report-th">Completed</span>
            <span className="report-th">Success rate</span>
            <span className="report-th">Value (completed)</span>
          </div>
          {webConvByMonth.map((m) => (
            <div className="report-tr" key={m.label}>
              <span className="report-td report-td-name">{m.label}</span>
              <span className="report-td">{m.total}</span>
              <span className="report-td">{m.completed}</span>
              <span className="report-td">{m.rate == null ? '—' : `${m.rate.toFixed(0)}%`}</span>
              <span className="report-td" title={reportFmtRand(m.completedValue)}>{reportFmtRand(m.completedValue)}</span>
            </div>
          ))}
        </div>
        <div className="report-caption">Website quotes = the line item the website itself created (not day-2/day-3 duplicates), grouped by the event&apos;s own date. &ldquo;Completed&rdquo; is the current status, so recent months will keep rising as staff mark events complete after the fact. Value = quote/invoice amount (Excl VAT) on the completed ones — manually entered value if set, else the amount auto-read from an uploaded quote or invoice.</div>
      </div>

      <div className="webstats-cols">
        <div className="webstats-section">
          <h4>Units used <span>by bookings</span></h4>
          {units.rows.length ? units.rows.slice(0, topN).map((r) => (
            <div className="webstats-row" key={r.abbr}>
              <div className="webstats-row-head"><span className="webstats-row-label" title={r.label}>{r.label}</span><span className="webstats-row-val">{r.events}</span></div>
              <div className="webstats-track"><span style={{ width: `${(r.events / units.maxEvents) * 100}%`, background: r.color ? `linear-gradient(90deg, ${r.color}, ${r.color})` : undefined }} /></div>
            </div>
          )) : <div className="webstats-muted">No unit bookings in this range.</div>}
        </div>
        <div className="webstats-section">
          <h4>Bookings per unit <span>events &middot; units deployed</span></h4>
          {units.rows.length ? units.rows.slice(0, topN).map((r) => (
            <div className="webstats-row" key={r.abbr}>
              <div className="webstats-row-head"><span className="webstats-row-label" title={r.label}>{r.label}</span><span className="webstats-row-val">{r.events} &middot; {r.deployed} units</span></div>
              <div className="webstats-track"><span className="is-src" style={{ width: `${(r.deployed / units.maxDeployed) * 100}%` }} /></div>
            </div>
          )) : <div className="webstats-muted">No unit bookings in this range.</div>}
        </div>
      </div>

      <div className="webstats-cols">
        <div className="webstats-section">
          <h4>Feature usage <span>share of {features.total} events</span></h4>
          {features.rows.map((r) => (
            <div className="webstats-row" key={r.key}>
              <div className="webstats-row-head"><span className="webstats-row-label">{r.label}</span><span className="webstats-row-val">{r.count} ({r.pct}%)</span></div>
              <div className="webstats-track"><span style={{ width: `${r.pct}%` }} /></div>
            </div>
          ))}
        </div>
        <div className="webstats-section report-donut-section">
          <h4>G / AI adoption <span>of {features.total} events</span></h4>
          <ReportDonut segments={[{ label: 'Used G/AI', value: features.gsAiUsed, color: '#2f73e6' }, { label: 'Did not', value: Math.max(0, features.total - features.gsAiUsed), color: 'var(--line)' }]} centerValue={`${features.total ? Math.round((features.gsAiUsed / features.total) * 100) : 0}%`} centerLabel="used G/AI" />
          <div className="report-legend"><span className="report-legend-item"><i style={{ background: '#2f73e6' }} />Used ({features.gsAiUsed})</span><span className="report-legend-item"><i style={{ background: 'var(--line)' }} />Not ({Math.max(0, features.total - features.gsAiUsed)})</span></div>
        </div>
      </div>

      <div className="webstats-section">
        <h4>Status distribution <span>{statusDist.total} events</span></h4>
        {statusDist.rows.length ? (
          <>
            <div className="report-stack">
              {statusDist.rows.map((r) => <span key={r.status} className="report-stack-seg" style={{ width: `${r.pct}%`, background: r.color }} title={`${r.status}: ${r.count} (${r.pct}%)`} />)}
            </div>
            <div className="report-stack-legend">
              {statusDist.rows.map((r) => <span className="report-stack-legend-item" key={r.status}><i style={{ background: r.color }} />{r.status} <em>{r.count} ({r.pct}%)</em></span>)}
            </div>
          </>
        ) : <div className="webstats-muted">No events in this range.</div>}
      </div>

      <div className="webstats-cols">
        <div className="webstats-section report-donut-section">
          <h4>Corporate vs Private <span>from booking forms</span></h4>
          <ReportDonut segments={[{ label: 'Corporate', value: corp.Corporate, color: '#2f73e6' }, { label: 'Private', value: corp.Private, color: '#22c55e' }, { label: 'Unclassified', value: corp.Unclassified, color: 'var(--line)' }]} centerValue={(corp.Corporate + corp.Private).toLocaleString()} centerLabel="classified" />
          <div className="report-legend">
            <span className="report-legend-item"><i style={{ background: '#2f73e6' }} />Corporate ({corp.Corporate})</span>
            <span className="report-legend-item"><i style={{ background: '#22c55e' }} />Private ({corp.Private})</span>
            <span className="report-legend-item"><i style={{ background: 'var(--line)' }} />Unclassified ({corp.Unclassified})</span>
          </div>
        </div>
        <div className="webstats-section report-note-section">
          <h4>Notes</h4>
          <ul className="report-notes">
            <li>Drafts (no date) are excluded from every dated metric.</li>
            <li>Revenue sums the <strong>Excl JC</strong> column on completed + in-progress events{moneyKey ? '' : ' — no “Excl JC” column found yet, so this reads R0'}.</li>
            <li>Corporate / Private comes from booking forms; events with no booking are Unclassified.</li>
            <li>KPI deltas compare the same window one year earlier.</li>
          </ul>
        </div>
      </div>

      <div className="webstats-foot">{curF.length.toLocaleString()} events &middot; {range.label} &middot; {regionSel.length ? `${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : 'all regions'}</div>
    </div>
  );
}

function reportNormName(s) { return (s || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
function reportIsoDate(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function reportFmtDate(d) { if (!d) return '—'; try { return new Date(d).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }); } catch { return d; } }
function reportHowLongAgo(d) {
  if (!d) return 'never booked';
  const then = new Date(d); const now = new Date();
  let months = (now.getFullYear() - then.getFullYear()) * 12 + (now.getMonth() - then.getMonth());
  if (now.getDate() < then.getDate()) months -= 1;
  if (months < 1) return 'this month';
  if (months < 12) return `${months} mo ago`;
  const y = Math.floor(months / 12), m = months % 12;
  return m ? `${y} yr ${m} mo ago` : `${y} yr ago`;
}
function reportResolveClientClass(classes) {
  const real = (classes || []).filter((c) => c.cl && c.cl !== 'Unclassified').sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return real.length ? real[0].cl : 'Unclassified';
}
function reportAggregateClients(events, money, classByKey) {
  const map = new Map();
  events.forEach((e) => {
    const name = (e.name || '').trim();
    if (!name) return;
    const key = name.toLowerCase();
    let c = map.get(key);
    if (!c) { c = { key, display: name, bookings: 0, total: 0, units: new Map(), lastDate: '', branches: new Set(), classes: [] }; map.set(key, c); }
    c.bookings += 1;
    c.total += money(e);
    (e.products || []).forEach((abbr) => { const q = Number((e.productQuantities || {})[abbr]) || 1; c.units.set(abbr, (c.units.get(abbr) || 0) + q); });
    if (e.date && e.date > c.lastDate) { c.lastDate = e.date; c.display = name; }
    (e.branch || []).forEach((b) => c.branches.add(b));
    const cl = classByKey.get(e.id);
    if (cl) c.classes.push({ date: e.date, cl });
  });
  return Array.from(map.values()).map((c) => ({
    ...c,
    prefUnits: Array.from(c.units.entries()).map(([abbr, count]) => ({ abbr, count })).sort((a, b) => b.count - a.count),
    cls: reportResolveClientClass(c.classes),
  }));
}

// Client leaderboards: top by bookings + by Excl-JC spend, preferred units,
// and a Corporate-only "not booked recently" follow-up list. Show-all subviews.
function ClientsReportView({ reports }) {
  const { year, canAccess, branchOptions, productFullNames, productStyles, branchStyles, customColumns } = reports;
  const [curEvents, curLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year } : 'skip');
  const [prevEvents, prevLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year - 1 } : 'skip');
  const classifications = useQuery(api.bookings.listClassifications, canAccess ? {} : 'skip');
  const recency = useQuery(api.events.clientRecency, canAccess ? {} : 'skip');

  const [regionSel, setRegionSel] = useState([]);
  const [rangeKey, setRangeKey] = useState('all');
  const [custom, setCustom] = useState({ start: '', end: '' });
  const [subview, setSubview] = useState(null);
  const [staleMonths, setStaleMonths] = useState(6);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'bookings', dir: 'desc' });

  const moneyKey = useMemo(() => reportResolveMoneyKey(customColumns), [customColumns]);
  const regionOptions = useMemo(() => (branchOptions || []).map((o) => ({ value: o.abbreviation, label: o.fullName || o.abbreviation, color: o.color })), [branchOptions]);
  const range = useMemo(() => (rangeKey === 'custom' ? { start: custom.start || `${year}-01-01`, end: custom.end || `${year}-12-31`, label: 'custom range' } : reportRangeFor(rangeKey, year)), [rangeKey, custom, year]);
  const prevRange = useMemo(() => reportShiftYear(range), [range]);
  const inRegion = useCallback((e) => !regionSel.length || (e.branch || []).some((b) => regionSel.includes(b)), [regionSel]);
  const money = useCallback((e) => (moneyKey ? reportParseMoney((e.customFields || {})[moneyKey]) : 0), [moneyKey]);
  const inWin = (e, win) => e.date && e.date >= win.start && e.date <= win.end;

  const classByKey = useMemo(() => {
    const m = new Map();
    (classifications || []).forEach((r) => { const s = (r.customerType || '').toLowerCase(); m.set(r.eventKey, s.includes('corporate') ? 'Corporate' : s.includes('private') ? 'Private' : 'Unclassified'); });
    return m;
  }, [classifications]);

  const curF = useMemo(() => (curEvents || []).filter((e) => inRegion(e) && inWin(e, range)), [curEvents, inRegion, range]);
  const prevF = useMemo(() => (prevEvents || []).filter((e) => inRegion(e) && inWin(e, prevRange)), [prevEvents, inRegion, prevRange]);

  const clients = useMemo(() => reportAggregateClients(curF, money, classByKey), [curF, money, classByKey]);
  const byBookings = useMemo(() => [...clients].sort((a, b) => b.bookings - a.bookings || b.total - a.total || a.display.localeCompare(b.display)), [clients]);
  const byAmount = useMemo(() => [...clients].sort((a, b) => b.total - a.total || b.bookings - a.bookings), [clients]);
  const maxBookings = Math.max(1, ...byBookings.map((c) => c.bookings));
  const maxTotal = Math.max(1, ...byAmount.map((c) => c.total));

  const kpi = useMemo(() => {
    const build = (evts) => { const agg = reportAggregateClients(evts, money, classByKey); const spend = agg.reduce((s, c) => s + c.total, 0); return { clients: agg.length, spend, avg: agg.length ? spend / agg.length : 0 }; };
    const cur = build(curF), prev = build(prevF);
    const before = new Set();
    [...(curEvents || []), ...(prevEvents || [])].forEach((e) => { if (e.date && e.date < range.start) { const n = reportNormName(e.name); if (n) before.add(n); } });
    const newC = byBookings.filter((c) => !before.has(c.key)).length;
    return { cur, prev, newC };
  }, [curF, prevF, curEvents, prevEvents, range, byBookings, money, classByKey]);

  const stale = useMemo(() => {
    const d = new Date(); d.setMonth(d.getMonth() - staleMonths); const cutoff = reportIsoDate(d);
    const list = (recency?.corporate || [])
      .filter((r) => (!regionSel.length || (r.branches || []).some((b) => regionSel.includes(b))) && (!r.lastDate || r.lastDate < cutoff))
      .sort((a, b) => String(a.lastDate || '').localeCompare(String(b.lastDate || '')));
    const hidden = recency?.unclassifiedCount || 0;
    return { list, hidden, cutoff };
  }, [recency, staleMonths, regionSel]);

  const loading = curEvents === undefined || prevEvents === undefined;
  const unitTagStyle = (abbr) => ({ background: (productStyles[abbr] || {}).background || 'var(--panel-alt)', color: (productStyles[abbr] || {}).color || 'var(--text)' });

  const head = (
    <>
      <header className="statspage-viewhead report-head">
        <div><h2>Clients</h2><p>Your best clients, their favourite units, and who&rsquo;s due a follow-up &mdash; {year}.</p></div>
      </header>
      <BoardLoadNotice loads={[curLoad, prevLoad]} />
    </>
  );
  if (loading) return <div className="statspage-view statspage-view-wide">{head}<div className="webstats-empty">Loading client reports&hellip;</div></div>;

  // ---- Show-all subview ----
  if (subview) {
    const isStale = subview === 'stale';
    const title = subview === 'amount' ? 'All clients by spend' : subview === 'stale' ? 'All corporate clients due a follow-up' : 'All clients by bookings';
    let rows = isStale ? stale.list.map((r) => ({ key: reportNormName(r.name), display: r.name, bookings: r.totalBookings, total: 0, lastDate: r.lastDate, branches: r.branches, cls: r.customerType, prefUnits: [] })) : [...clients];
    if (search.trim()) { const q = search.trim().toLowerCase(); rows = rows.filter((c) => c.display.toLowerCase().includes(q)); }
    const dir = sort.dir === 'asc' ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      if (sort.key === 'name') return dir * a.display.localeCompare(b.display);
      if (sort.key === 'lastDate') return dir * String(a.lastDate || '').localeCompare(String(b.lastDate || ''));
      return dir * ((a[sort.key] || 0) - (b[sort.key] || 0));
    });
    const th = (key, label, cls) => <button type="button" className={`report-th${sort.key === key ? ' is-sorted' : ''} ${cls || ''}`} onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}>{label}{sort.key === key ? <span aria-hidden="true">{sort.dir === 'desc' ? ' ▾' : ' ▴'}</span> : null}</button>;
    return (
      <div className="statspage-view statspage-view-wide report-view">
        <header className="statspage-viewhead report-head">
          <div><button type="button" className="report-back" onClick={() => { setSubview(null); setSearch(''); }}>&larr; Back to Clients</button><h2>{title}</h2><p>{rows.length} clients{regionSel.length ? ` · ${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : ''}{isStale ? ` · not booked in ${staleMonths}+ months` : ` · ${range.label}`}</p></div>
          <input className="report-search" type="search" placeholder="Search clients…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </header>
        <div className={`report-table${isStale ? ' is-stale' : ''}`}>
          <div className="report-tr report-thead">
            {th('name', 'Client', 'report-td-name')}
            {th('bookings', 'Bookings')}
            {isStale ? null : th('total', 'Excl JC')}
            {isStale ? th('lastDate', 'Last booking') : th('lastDate', 'Last')}
            {isStale ? <span className="report-th">How long</span> : <span className="report-th report-td-units">Preferred units</span>}
            <span className="report-th report-td-region">Region</span>
            {isStale ? null : <span className="report-th">Type</span>}
          </div>
          {rows.map((c) => (
            <div className="report-tr" key={c.key}>
              <span className="report-td report-td-name" title={c.display}>{c.display}</span>
              <span className="report-td">{c.bookings}</span>
              {isStale ? null : <span className="report-td">{reportFmtRand(c.total)}</span>}
              <span className="report-td">{reportFmtDate(c.lastDate)}</span>
              {isStale ? <span className="report-td">{reportHowLongAgo(c.lastDate)}</span> : (
                <span className="report-td report-td-units">{c.prefUnits.slice(0, 3).map((u) => <span className="report-unit-tag" key={u.abbr} style={unitTagStyle(u.abbr)}>{productFullNames[u.abbr] || u.abbr}</span>)}</span>
              )}
              <span className="report-td report-td-region">{(c.branches instanceof Set ? Array.from(c.branches) : (c.branches || [])).map((b) => <span className="report-branch-tag" key={b} style={{ background: (branchStyles[b] || {}).background, color: (branchStyles[b] || {}).color }}>{b}</span>)}</span>
              {isStale ? null : <span className={`report-td report-class report-class-${(c.cls || 'Unclassified').toLowerCase()}`}>{c.cls}</span>}
            </div>
          ))}
          {!rows.length ? <div className="webstats-muted report-empty-row">No clients match.</div> : null}
        </div>
      </div>
    );
  }

  const rankRow = (c, i, kind, max) => {
    const pref = c.prefUnits[0];
    return (
      <div className="report-rank-row" key={c.key}>
        <span className="report-rank-num">{i + 1}</span>
        <div className="report-rank-main">
          <div className="report-rank-head"><span className="report-rank-name" title={c.display}>{c.display}</span><span className="report-rank-val">{kind === 'amount' ? reportFmtRand(c.total) : c.bookings}</span></div>
          <div className="webstats-track"><span className={kind === 'amount' ? 'is-src' : ''} style={{ width: `${((kind === 'amount' ? c.total : c.bookings) / max) * 100}%` }} /></div>
          <div className="report-rank-meta">{pref ? <span className="report-unit-tag" style={unitTagStyle(pref.abbr)}>{productFullNames[pref.abbr] || pref.abbr}</span> : null}<span>{kind === 'amount' ? `${c.bookings} bookings` : reportFmtRand(c.total)} · last {reportFmtDate(c.lastDate)}</span></div>
        </div>
      </div>
    );
  };

  return (
    <div className="statspage-view statspage-view-wide report-view">
      {head}
      <ReportFilterBar regionOptions={regionOptions} regionSel={regionSel} setRegionSel={setRegionSel} rangeKey={rangeKey} setRangeKey={setRangeKey} custom={custom} setCustom={setCustom} />

      <div className="webseo-kpis report-kpis report-kpis-4">
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kpi.cur.clients.toLocaleString()}</strong><DeltaBadge value={reportPctChange(kpi.cur.clients, kpi.prev.clients)} suffix="%" /></div><span>Active clients</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{kpi.newC.toLocaleString()}</strong></div><span>New clients</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{reportFmtRand(kpi.cur.spend)}</strong><DeltaBadge value={reportPctChange(kpi.cur.spend, kpi.prev.spend)} suffix="%" /></div><span>Total spend (Excl JC)</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{reportFmtRand(kpi.cur.avg)}</strong><DeltaBadge value={reportPctChange(kpi.cur.avg, kpi.prev.avg)} suffix="%" /></div><span>Avg / client</span></div>
      </div>
      <div className="report-caption">{clients.length} clients · {range.label}{regionSel.length ? ` · ${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : ' · all regions'} · deltas vs {prevRange.start.slice(0, 4)}</div>

      <div className="webstats-cols">
        <div className="webstats-section">
          <h4>Top clients by bookings <span>{byBookings.length}</span>{byBookings.length > 10 ? <button type="button" className="report-showall" onClick={() => { setSubview('bookings'); setSort({ key: 'bookings', dir: 'desc' }); }}>Show all</button> : null}</h4>
          {byBookings.length ? byBookings.slice(0, 10).map((c, i) => rankRow(c, i, 'bookings', maxBookings)) : <div className="webstats-muted">No client bookings in this range.</div>}
        </div>
        <div className="webstats-section">
          <h4>Top clients by spend <span>Excl JC</span>{byAmount.length > 10 ? <button type="button" className="report-showall" onClick={() => { setSubview('amount'); setSort({ key: 'total', dir: 'desc' }); }}>Show all</button> : null}</h4>
          {byAmount.length && maxTotal > 0 ? byAmount.slice(0, 10).map((c, i) => rankRow(c, i, 'amount', maxTotal)) : <div className="webstats-muted">{moneyKey ? 'No spend recorded in this range.' : 'No “Excl JC” column found yet.'}</div>}
        </div>
      </div>

      <div className="webstats-section">
        <h4>Preferred units <span>top 10 clients</span></h4>
        {byBookings.slice(0, 10).map((c) => (
          <div className="report-pref-row" key={c.key}>
            <span className="report-pref-name" title={c.display}>{c.display}</span>
            <span className="report-pref-tags">{c.prefUnits.slice(0, 4).map((u) => <span className="report-unit-tag" key={u.abbr} style={unitTagStyle(u.abbr)}>{productFullNames[u.abbr] || u.abbr} ×{u.count}</span>)}{c.prefUnits.length > 4 ? <span className="report-pref-more">+{c.prefUnits.length - 4}</span> : null}</span>
          </div>
        ))}
        {!byBookings.length ? <div className="webstats-muted">No clients in this range.</div> : null}
      </div>

      <div className="webstats-section report-stale-section">
        <h4>Not booked recently <span>corporate only</span>{stale.list.length > 10 ? <button type="button" className="report-showall" onClick={() => { setSubview('stale'); setSort({ key: 'lastDate', dir: 'asc' }); }}>Show all</button> : null}</h4>
        <div className="report-stale-controls">
          <div className="webstats-tabs">
            {[3, 6, 12].map((m) => <button key={m} type="button" className={staleMonths === m ? 'is-active' : ''} onClick={() => setStaleMonths(m)}>{m} months</button>)}
          </div>
          <span className="report-stale-hint">Measured from each client&rsquo;s most recent event (ignores the date range above).</span>
        </div>
        {stale.list.length ? stale.list.slice(0, 10).map((r) => (
          <div className="webstats-row report-stale-row" key={reportNormName(r.name)}>
            <div className="webstats-row-head"><span className="webstats-row-label" title={r.name}>{r.name}</span><span className="webstats-row-val">{reportHowLongAgo(r.lastDate)}</span></div>
            <div className="report-stale-meta">last event {reportFmtDate(r.lastDate)} · {r.totalBookings} booking{r.totalBookings === 1 ? '' : 's'}{(r.branches || []).length ? ' · ' : ''}{(r.branches || []).map((b) => <span className="report-branch-tag" key={b} style={{ background: (branchStyles[b] || {}).background, color: (branchStyles[b] || {}).color }}>{b}</span>)}</div>
          </div>
        )) : <div className="webstats-empty">No corporate clients are overdue for a follow-up 🎉</div>}
        {stale.hidden ? <div className="report-caption">+{stale.hidden} unclassified clients hidden — no booking form on file to confirm they&rsquo;re corporate.</div> : null}
      </div>

      <div className="webstats-foot">{clients.length.toLocaleString()} clients · {range.label} · {regionSel.length ? `${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : 'all regions'}</div>
    </div>
  );
}

function reportTopKey(obj) { let best = null, n = -1; for (const k in obj) { if (obj[k] > n) { n = obj[k]; best = k; } } return best; }
function reportComputeCommission(event, attendant, overrideMap, rates, attendantRecordMap) {
  const month = getEventMonth(event);
  const ov = overrideMap.get(`${month}|${attendant}|${event.id}`);
  const has = (v) => v !== '' && v != null;
  const isFT = attendantRecordMap[attendant]?.isFullTimeEmployee;
  const autoHours = getAutomaticCommissionHours(event, isFT);
  const hoursPayable = ov && has(ov.hoursPayable) ? parseCommissionHoursInput(ov.hoursPayable) : autoHours;
  const amount = ov && has(ov.amount) ? Number(ov.amount) : calculateCommissionAmount(hoursPayable, rates);
  const car = ov && has(ov.car) ? Number(ov.car) : 0;
  const km = ov && has(ov.km) ? Number(ov.km) : 0;
  const travel = calculateCommissionTravel(km, rates);
  const hasOverride = Boolean(ov && (has(ov.amount) || has(ov.hoursPayable) || has(ov.km) || has(ov.car)));
  return { hoursPayable: Number(hoursPayable) || 0, amount: Number(amount) || 0, car, km, travel, grand: (Number(amount) || 0) + car + travel, hasOverride };
}
function reportAggregateAttendants(events, overrideMap, rates, attendantRecordMap) {
  const map = new Map();
  events.forEach((e) => {
    (e.attendants || []).forEach((att) => {
      let a = map.get(att);
      if (!a) { a = { name: att, functions: 0, commission: 0, km: 0, hours: 0, covered: 0, months: {}, regions: {}, units: {}, firstDate: '', lastDate: '', estimated: false }; map.set(att, a); }
      const c = reportComputeCommission(e, att, overrideMap, rates, attendantRecordMap);
      a.functions += 1; a.commission += c.grand; a.km += c.km; a.hours += c.hoursPayable;
      if (c.hasOverride) a.covered += 1; else a.estimated = true;
      const m = getEventMonth(e); a.months[m] = (a.months[m] || 0) + 1;
      (e.branch || []).forEach((b) => { a.regions[b] = (a.regions[b] || 0) + 1; });
      (e.products || []).forEach((p) => { a.units[p] = (a.units[p] || 0) + 1; });
      if (e.date) { if (!a.firstDate || e.date < a.firstDate) a.firstDate = e.date; if (e.date > a.lastDate) a.lastDate = e.date; }
    });
  });
  return Array.from(map.values()).map((a) => ({ ...a, avgKm: a.functions ? a.km / a.functions : 0, avgR: a.functions ? a.commission / a.functions : 0, busiestMonth: reportTopKey(a.months), topRegion: reportTopKey(a.regions), topUnit: reportTopKey(a.units) }));
}

// Attendant activity: functions worked, commission earned, distance travelled.
function AttendantsReportView({ reports }) {
  const { year, canAccess, role, isAdmin, branchOptions, productFullNames, branchStyles, attendantStyles, attendantRecordMap } = reports;
  const canSee = isAdmin || role === 'manager';
  const [curEvents, curLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year } : 'skip');
  const [prevEvents, prevLoad] = useResilientQuery(api.events.listByWorkspaceYear, canAccess ? { workspaceYear: year - 1 } : 'skip');
  const ratesRecord = useQuery(api.commissions.getRates, (canAccess && canSee) ? {} : 'skip');
  const curOverrides = useQuery(api.commissions.listYearOverrides, (canAccess && canSee) ? { year } : 'skip');
  const prevOverrides = useQuery(api.commissions.listYearOverrides, (canAccess && canSee) ? { year: year - 1 } : 'skip');

  const [regionSel, setRegionSel] = useState([]);
  const [rangeKey, setRangeKey] = useState('all');
  const [custom, setCustom] = useState({ start: '', end: '' });
  const [subview, setSubview] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'functions', dir: 'desc' });

  const rates = useMemo(() => normalizeCommissionRates(ratesRecord), [ratesRecord]);
  const regionOptions = useMemo(() => (branchOptions || []).map((o) => ({ value: o.abbreviation, label: o.fullName || o.abbreviation, color: o.color })), [branchOptions]);
  const range = useMemo(() => (rangeKey === 'custom' ? { start: custom.start || `${year}-01-01`, end: custom.end || `${year}-12-31`, label: 'custom range' } : reportRangeFor(rangeKey, year)), [rangeKey, custom, year]);
  const prevRange = useMemo(() => reportShiftYear(range), [range]);
  const inRegion = useCallback((e) => !regionSel.length || (e.branch || []).some((b) => regionSel.includes(b)), [regionSel]);
  const inWin = (e, win) => e.date && e.date >= win.start && e.date <= win.end;

  const curOverrideMap = useMemo(() => { const m = new Map(); (curOverrides || []).forEach((o) => m.set(`${o.month}|${o.attendant}|${o.eventId}`, o)); return m; }, [curOverrides]);
  const prevOverrideMap = useMemo(() => { const m = new Map(); (prevOverrides || []).forEach((o) => m.set(`${o.month}|${o.attendant}|${o.eventId}`, o)); return m; }, [prevOverrides]);

  const curF = useMemo(() => (curEvents || []).filter((e) => inRegion(e) && inWin(e, range)), [curEvents, inRegion, range]);
  const prevF = useMemo(() => (prevEvents || []).filter((e) => inRegion(e) && inWin(e, prevRange)), [prevEvents, inRegion, prevRange]);

  const att = useMemo(() => reportAggregateAttendants(curF, curOverrideMap, rates, attendantRecordMap), [curF, curOverrideMap, rates, attendantRecordMap]);
  const prevAtt = useMemo(() => reportAggregateAttendants(prevF, prevOverrideMap, rates, attendantRecordMap), [prevF, prevOverrideMap, rates, attendantRecordMap]);

  const team = useMemo(() => {
    const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
    const build = (arr) => ({ functions: sum(arr, (a) => a.functions), attendants: arr.length, commission: sum(arr, (a) => a.commission), km: sum(arr, (a) => a.km), hours: sum(arr, (a) => a.hours), covered: sum(arr, (a) => a.covered) });
    return { cur: build(att), prev: build(prevAtt) };
  }, [att, prevAtt]);

  const byFunctions = useMemo(() => [...att].sort((a, b) => b.functions - a.functions || b.commission - a.commission), [att]);
  const byCommission = useMemo(() => [...att].sort((a, b) => b.commission - a.commission), [att]);
  const byDistance = useMemo(() => [...att].sort((a, b) => b.km - a.km), [att]);
  const maxFn = Math.max(1, ...att.map((a) => a.functions));
  const maxComm = Math.max(1, ...att.map((a) => a.commission));
  const maxKm = Math.max(1, ...att.map((a) => a.km));

  const monthly = useMemo(() => {
    const bucket = (arr) => { const out = Array(12).fill(0); arr.forEach((e) => { if (e.date) { const m = new Date(e.date).getMonth(); if (m >= 0 && m < 12) out[m] += (e.attendants || []).length; } }); return out; };
    const cur = bucket((curEvents || []).filter(inRegion)); const prev = bucket((prevEvents || []).filter(inRegion));
    return { cur, prev, max: Math.max(1, ...cur, ...prev) };
  }, [curEvents, prevEvents, inRegion]);

  const week = useMemo(() => {
    const w = reportWeekWindows();
    const base = (curEvents || []).filter(inRegion);
    const tally = (win) => base.filter((e) => inWin(e, win)).reduce((s, e) => s + (e.attendants || []).length, 0);
    return { thisWeek: tally(w.thisWeek), lastWeek: tally(w.lastWeek), windows: w };
  }, [curEvents, inRegion]);

  const loading = curEvents === undefined || prevEvents === undefined || (canSee && (curOverrides === undefined || ratesRecord === undefined));
  const chipStyle = (name) => ({ background: (attendantStyles[name] || {}).background || 'var(--panel-alt)', color: (attendantStyles[name] || {}).color || 'var(--text)' });
  const coverage = team.cur.functions ? Math.round((team.cur.covered / team.cur.functions) * 100) : 0;

  const head = (
    <>
      <header className="statspage-viewhead report-head">
        <div><h2>Attendants</h2><p>Functions worked, commission earned and distance travelled &mdash; {year}.</p></div>
      </header>
      <BoardLoadNotice loads={[curLoad, prevLoad]} />
    </>
  );
  if (loading) return <div className="statspage-view statspage-view-wide">{head}<div className="webstats-empty">Loading attendant reports&hellip;</div></div>;

  const attRow = (a, i) => (
    <div className="report-att-tr" key={a.name}>
      <span className="report-att-rank">{i + 1}</span>
      <span className="report-att-name"><span className="report-att-chip" style={chipStyle(a.name)}>{a.name}</span>{attendantRecordMap[a.name]?.isFullTimeEmployee ? <span className="report-ft-tag" title="Full-time employee">FT</span> : null}</span>
      <span className="report-att-num">{a.functions}</span>
      {canSee ? <span className="report-att-num" title={a.estimated ? 'Includes estimated (rate-based) commission' : 'All confirmed on commission sheets'}>{a.estimated ? '~' : ''}{reportFmtRand(a.commission)}</span> : null}
      {canSee ? <span className="report-att-num">{Math.round(a.km).toLocaleString()} km</span> : null}
      {canSee ? <span className="report-att-num">{a.functions ? a.avgKm.toFixed(0) : '—'}</span> : null}
      <span className="report-att-num">{a.hours.toFixed(0)}</span>
      <span className="report-att-sub">{a.busiestMonth || '—'}</span>
      <span className="report-att-sub">{a.topRegion ? <span className="report-branch-tag" style={{ background: (branchStyles[a.topRegion] || {}).background, color: (branchStyles[a.topRegion] || {}).color }}>{a.topRegion}</span> : '—'}</span>
      <span className="report-att-sub" title={a.topUnit ? (productFullNames[a.topUnit] || a.topUnit) : ''}>{a.topUnit ? (productFullNames[a.topUnit] || a.topUnit) : '—'}</span>
    </div>
  );
  const tableHead = (
    <div className={`report-att-tr report-att-head${canSee ? '' : ' is-basic'}`}>
      <span className="report-att-rank">#</span>
      <button type="button" className={`report-th${sort.key === 'name' ? ' is-sorted' : ''}`} onClick={() => setSort((s) => ({ key: 'name', dir: s.key === 'name' && s.dir === 'asc' ? 'desc' : 'asc' }))}>Attendant</button>
      <button type="button" className={`report-th${sort.key === 'functions' ? ' is-sorted' : ''}`} onClick={() => setSort((s) => ({ key: 'functions', dir: s.key === 'functions' && s.dir === 'desc' ? 'asc' : 'desc' }))}>Functions</button>
      {canSee ? <button type="button" className={`report-th${sort.key === 'commission' ? ' is-sorted' : ''}`} onClick={() => setSort((s) => ({ key: 'commission', dir: s.key === 'commission' && s.dir === 'desc' ? 'asc' : 'desc' }))}>Commission</button> : null}
      {canSee ? <button type="button" className={`report-th${sort.key === 'km' ? ' is-sorted' : ''}`} onClick={() => setSort((s) => ({ key: 'km', dir: s.key === 'km' && s.dir === 'desc' ? 'asc' : 'desc' }))}>Distance</button> : null}
      {canSee ? <span className="report-th">Avg km</span> : null}
      <button type="button" className={`report-th${sort.key === 'hours' ? ' is-sorted' : ''}`} onClick={() => setSort((s) => ({ key: 'hours', dir: s.key === 'hours' && s.dir === 'desc' ? 'asc' : 'desc' }))}>Hours</button>
      <span className="report-th">Busiest</span>
      <span className="report-th">Region</span>
      <span className="report-th">Top unit</span>
    </div>
  );

  if (subview) {
    let rows = [...att];
    if (search.trim()) { const q = search.trim().toLowerCase(); rows = rows.filter((a) => a.name.toLowerCase().includes(q)); }
    const dir = sort.dir === 'asc' ? 1 : -1;
    rows = [...rows].sort((a, b) => sort.key === 'name' ? dir * a.name.localeCompare(b.name) : dir * ((a[sort.key] || 0) - (b[sort.key] || 0)));
    return (
      <div className={`statspage-view statspage-view-wide report-view report-att${canSee ? '' : ' is-basic'}`}>
        <header className="statspage-viewhead report-head">
          <div><button type="button" className="report-back" onClick={() => { setSubview(false); setSearch(''); }}>&larr; Back to Attendants</button><h2>All attendants</h2><p>{rows.length} attendants · {range.label}</p></div>
          <input className="report-search" type="search" placeholder="Search attendants…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </header>
        <div className="report-att-table">{tableHead}{rows.map(attRow)}{!rows.length ? <div className="webstats-muted report-empty-row">No attendants match.</div> : null}</div>
      </div>
    );
  }

  return (
    <div className={`statspage-view statspage-view-wide report-view report-att${canSee ? '' : ' is-basic'}`}>
      {head}
      <ReportFilterBar regionOptions={regionOptions} regionSel={regionSel} setRegionSel={setRegionSel} rangeKey={rangeKey} setRangeKey={setRangeKey} custom={custom} setCustom={setCustom} />

      <div className={`webseo-kpis report-kpis ${canSee ? 'report-kpis-5' : 'report-kpis-3'}`}>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{team.cur.functions.toLocaleString()}</strong><DeltaBadge value={reportPctChange(team.cur.functions, team.prev.functions)} suffix="%" /></div><span>Functions worked</span></div>
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{team.cur.attendants.toLocaleString()}</strong><DeltaBadge value={reportPctChange(team.cur.attendants, team.prev.attendants)} suffix="%" /></div><span>Active attendants</span></div>
        {canSee ? <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{reportFmtRand(team.cur.commission)}</strong><DeltaBadge value={reportPctChange(team.cur.commission, team.prev.commission)} suffix="%" /></div><span>Commission earned</span></div> : null}
        {canSee ? <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{Math.round(team.cur.km).toLocaleString()} km</strong><DeltaBadge value={reportPctChange(team.cur.km, team.prev.km)} suffix="%" /></div><span>Distance travelled</span></div> : null}
        <div className="webseo-kpi"><div className="webseo-kpi-top"><strong>{Math.round(team.cur.hours).toLocaleString()}</strong><DeltaBadge value={reportPctChange(team.cur.hours, team.prev.hours)} suffix="%" /></div><span>Total hours</span></div>
      </div>
      {canSee ? <div className="report-caption">Avg {reportFmtRand(team.cur.functions ? team.cur.commission / team.cur.functions : 0)} / function · {coverage}% of functions have commission-sheet figures (the rest use rate estimates, shown with ~).</div> : <div className="report-caption">Commission &amp; distance are shown to admins and managers only.</div>}

      <div className="webstats-section">
        <h4>Attendant leaderboard <span>{att.length} attendants</span>{att.length > 10 ? <button type="button" className="report-showall" onClick={() => setSubview(true)}>Show all</button> : null}</h4>
        <div className="report-att-table">{tableHead}{byFunctions.slice(0, 10).map(attRow)}{!att.length ? <div className="webstats-muted report-empty-row">No attendant activity in this range.</div> : null}</div>
      </div>

      {canSee ? (
        <div className="webstats-cols report-att-charts">
          <div className="webstats-section"><h4>Top by functions</h4>{byFunctions.slice(0, 8).map((a) => <div className="webstats-row" key={a.name}><div className="webstats-row-head"><span className="webstats-row-label">{a.name}</span><span className="webstats-row-val">{a.functions}</span></div><div className="webstats-track"><span style={{ width: `${(a.functions / maxFn) * 100}%` }} /></div></div>)}</div>
          <div className="webstats-section"><h4>Top by commission</h4>{byCommission.slice(0, 8).map((a) => <div className="webstats-row" key={a.name}><div className="webstats-row-head"><span className="webstats-row-label">{a.name}</span><span className="webstats-row-val">{reportFmtRand(a.commission)}</span></div><div className="webstats-track"><span className="is-src" style={{ width: `${(a.commission / maxComm) * 100}%` }} /></div></div>)}</div>
          <div className="webstats-section"><h4>Top by distance</h4>{byDistance.slice(0, 8).map((a) => <div className="webstats-row" key={a.name}><div className="webstats-row-head"><span className="webstats-row-label">{a.name}</span><span className="webstats-row-val">{Math.round(a.km).toLocaleString()} km</span></div><div className="webstats-track"><span className="is-country" style={{ width: `${(a.km / maxKm) * 100}%` }} /></div></div>)}</div>
        </div>
      ) : (
        <div className="webstats-section"><h4>Top by functions</h4>{byFunctions.slice(0, 10).map((a) => <div className="webstats-row" key={a.name}><div className="webstats-row-head"><span className="webstats-row-label">{a.name}</span><span className="webstats-row-val">{a.functions}</span></div><div className="webstats-track"><span style={{ width: `${(a.functions / maxFn) * 100}%` }} /></div></div>)}</div>
      )}

      <div className="webstats-section">
        <h4>Functions by month <span>{year} vs {year - 1}</span></h4>
        <div className="report-trend">
          {REPORT_MONTHS.map((m, i) => (
            <div className="report-trend-col" key={m} title={`${m}: ${monthly.cur[i]} (${year}) · ${monthly.prev[i]} (${year - 1})`}>
              <div className="report-trend-bars"><span className="report-trend-bar is-prev" style={{ height: `${(monthly.prev[i] / monthly.max) * 100}%` }} /><span className="report-trend-bar is-cur" style={{ height: `${(monthly.cur[i] / monthly.max) * 100}%` }} /></div>
              <span className="report-trend-lbl">{m}</span>
            </div>
          ))}
        </div>
        <div className="report-legend"><span className="report-legend-item"><i className="is-cur" />{year}</span><span className="report-legend-item"><i className="is-prev" />{year - 1}</span><span className="report-legend-item">This week <strong>{week.thisWeek}</strong> vs last <strong>{week.lastWeek}</strong> functions <DeltaBadge value={reportPctChange(week.thisWeek, week.lastWeek)} suffix="%" /></span></div>
      </div>

      <div className="webstats-section report-note-section">
        <h4>How to read these numbers</h4>
        <ul className="report-notes">
          <li><strong>Distance &amp; commission</strong> are only exact where a manager filled that month&rsquo;s commission sheet. Uncovered functions count <strong>0&nbsp;km</strong> and estimate commission from the hours&nbsp;×&nbsp;rate table — those totals show a <strong>~</strong>. This range: {coverage}% covered.</li>
          <li><strong>FT</strong> = full-time employee; their commission may not be paid out the same way, so read those figures with care.</li>
          <li>One event with two attendants counts as a function for <em>each</em> — team functions can exceed event count.</li>
          <li>Drafts (no date) are excluded; rates are today&rsquo;s configured rates applied to all periods.</li>
        </ul>
      </div>

      <div className="webstats-foot">{att.length.toLocaleString()} attendants · {team.cur.functions.toLocaleString()} functions · {range.label} · {regionSel.length ? `${regionSel.length} region${regionSel.length > 1 ? 's' : ''}` : 'all regions'}</div>
    </div>
  );
}

function healthAgo(ms) {
  if (ms == null) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
function healthUptime(sec) {
  if (!sec) return '—';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((sec % 3600) / 60)}m`;
}
function healthSince(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime(); if (!t) return '—';
  return healthUptime(Math.round((Date.now() - t) / 1000));
}
function healthBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
}
function healthLevel(pct, warn, crit) { return pct >= crit ? 'is-crit' : pct >= warn ? 'is-warn' : 'is-ok'; }

// VPS + per-app health, restart history and last-backup status.
function healthFmtDays(days) {
  if (days == null) return null;
  if (days < 1) return `${Math.round(days * 24)}h`;
  return `${days.toFixed(1)} days`;
}

function HealthWeeklySummary({ summary }) {
  if (summary === undefined) return <div className="webstats-section"><div className="webstats-empty">Crunching the last 7 days&hellip;</div></div>;
  if (!summary) return <div className="webstats-section"><div className="webstats-empty">Not enough health history yet — check back after the collector has run a while.</div></div>;

  const row = (title, verdict, text) => (
    <div className="webstats-section">
      <h4>{title} <span className={verdict === 'fine' ? 'health-ok-txt' : 'health-bad-txt'}>{verdict === 'fine' ? 'coping fine' : 'worth a look'}</span></h4>
      <p className="webstats-muted">{text}</p>
    </div>
  );

  const diskLine = summary.disk.trend === 'growing'
    ? `That's a steady climb of about +${summary.disk.pctPerDay.toFixed(1)} percentage points/day (~${summary.disk.gbPerDay.toFixed(1)}GB/day).${summary.disk.daysUntilFull != null ? ` At that rate, with ${summary.disk.diskFreeGb}GB free right now, the disk fills in roughly ${healthFmtDays(summary.disk.daysUntilFull)} if nothing changes.` : ''}`
    : summary.disk.trend === 'shrinking'
      ? `Disk usage is trending down (about ${summary.disk.pctPerDay.toFixed(1)} pts/day) — space was freed up this week.`
      : `Disk usage has been flat this week.`;

  return (
    <div className="health-summary">
      {row('CPU', summary.cpu.verdict, `Averages ${summary.cpu.avg}% all week, peak ${summary.cpu.max}%.${summary.cpu.sustainedHours ? ` ${summary.cpu.sustainedHours} hour(s) had a sustained (hourly-average) load over 70%.` : ' No sustained load — any spikes were brief.'}`)}
      {row('Memory', summary.mem.verdict, `Steady ${summary.mem.avg}% average, peaked at ${summary.mem.max}% (currently ${summary.mem.liveUsedMb}/${summary.mem.liveTotalMb}MB).`)}
      {row('App stability', summary.apps.verdict, summary.apps.downApps.length ? `${summary.apps.downHours} hour(s) had an app down: ${summary.apps.downApps.join(', ')}.` : 'Zero downtime — no monitored app went down and no container restarted all week.')}
      <div className="webstats-section">
        <h4>Disk — the one to watch <span className={summary.disk.verdict === 'fine' ? 'health-ok-txt' : 'health-bad-txt'}>{summary.disk.verdict === 'fine' ? 'coping fine' : 'worth a look'}</span></h4>
        <div className="report-att-table">
          <div className="report-att-tr health-bk-head" style={{ gridTemplateColumns: '1fr 1fr', minWidth: 260 }}><span>Date</span><span>Peak disk usage</span></div>
          {summary.disk.dailyPeaks.map((d) => (
            <div className="report-att-tr health-bk-row" style={{ gridTemplateColumns: '1fr 1fr', minWidth: 260 }} key={d.date}>
              <span>{d.date}</span>
              <span className={d.peakPct >= 93 ? 'health-bad-txt' : ''}>{d.peakPct}%{d.peakPct >= 93 ? ' ← issue threshold' : ''}</span>
            </div>
          ))}
        </div>
        <p className="webstats-muted" style={{ marginTop: 8 }}>Currently {summary.disk.currentPct}% full ({summary.disk.diskFreeGb}GB free of {summary.disk.diskTotalGb}GB). {diskLine}</p>
      </div>
    </div>
  );
}

function ServerHealthView({ reports }) {
  const canAccess = reports?.canAccess;
  const latest = useQuery(api.serverHealth.getLatest, canAccess ? {} : 'skip');
  const backups = useQuery(api.serverHealth.getBackups, canAccess ? { limit: 20 } : 'skip');
  const snap = useMemo(() => { if (!latest?.payload) return null; try { return JSON.parse(latest.payload); } catch { return null; } }, [latest]);
  const [showSummary, setShowSummary] = useState(false);
  const summary = useQuery(api.serverHealthSummary.getWeeklySummary, canAccess && showSummary ? {} : 'skip');

  const head = (
    <header className="statspage-viewhead report-head">
      <div><h2>Server Health</h2><p>Live status of the VPS and every app it hosts.</p></div>
      {canAccess ? (
        <div className="webstats-controls">
          <button className="primary-button" type="button" onClick={() => setShowSummary((v) => !v)}>
            {showSummary ? 'Hide 7 Day Summary' : '7 Day Summary'}
          </button>
        </div>
      ) : null}
    </header>
  );
  if (latest === undefined) return <div className="statspage-view statspage-view-wide">{head}<div className="webstats-empty">Loading server health&hellip;</div></div>;
  if (!latest || !snap) return <div className="statspage-view statspage-view-wide">{head}<div className="webstats-empty">No health data yet — the collector runs every 5 minutes, check back shortly.</div></div>;

  const now = Date.now();
  const ageMs = now - latest.ts;
  const stale = ageMs > 16 * 60 * 1000;
  const host = snap.host || {};
  const apps = snap.apps || [];
  const containers = snap.containers || [];
  const lastBackup = (backups || [])[0];
  const backupStale = !lastBackup || (now - lastBackup.ts) > 36 * 60 * 60 * 1000;
  const bannerOk = snap.overallOk && !stale;

  const gauge = (label, pct, sub, warn, crit) => (
    <div className="health-gauge">
      <div className="health-gauge-head"><span>{label}</span><span>{sub}</span></div>
      <div className="health-bar"><span className={healthLevel(pct, warn, crit)} style={{ width: `${Math.min(100, pct)}%` }} /></div>
    </div>
  );

  return (
    <div className="statspage-view statspage-view-wide report-view">
      {head}
      <div className={`health-banner ${bannerOk ? 'is-ok' : 'is-bad'}`}>
        <span className="health-dot" />
        <strong>{stale ? 'Collector offline — data may be out of date' : snap.overallOk ? 'All systems operational' : 'Issues detected'}</strong>
        <span className="health-banner-meta">updated {healthAgo(ageMs)} · uptime {healthUptime(host.uptimeSec)} · load {host.load}</span>
      </div>

      {showSummary ? <HealthWeeklySummary summary={summary} /> : null}

      <div className="webstats-cols health-gauges">
        <div className="webstats-section">
          <h4>Host resources</h4>
          {gauge('CPU', host.cpuPct || 0, `${host.cpuPct || 0}% · ${host.ncpu || '?'} vCPU`, 70, 90)}
          {gauge('Memory', snap.memPct || 0, `${host.memUsedMb || 0} / ${host.memTotalMb || 0} MB · ${snap.memPct}%`, 80, 92)}
          {gauge('Disk', snap.diskPct || 0, `${host.diskUsedGb || 0} / ${host.diskTotalGb || 0} GB · ${host.diskFreeGb || 0} GB free`, 80, 90)}
          {snap.diskPct >= 85 ? <div className="health-warn-note">Disk is {snap.diskPct}% full — watch this; Docker build cache tends to creep up.</div> : null}
        </div>
        <div className="webstats-section">
          <h4>Latest backup</h4>
          {lastBackup ? (
            <div className={`health-backup ${lastBackup.ok && !backupStale ? 'is-ok' : 'is-bad'}`}>
              <div className="health-backup-status"><span className="health-dot" />{lastBackup.ok ? 'Backup succeeded' : 'Backup FAILED'}{backupStale ? ' · overdue' : ''}</div>
              <div className="health-backup-meta">{healthAgo(now - lastBackup.ts)} · {lastBackup.label || 'backup'} · {healthBytes(lastBackup.sizeBytes)} · &rarr; {lastBackup.target}</div>
              {lastBackup.detail ? <div className="webstats-muted">{lastBackup.detail}</div> : null}
            </div>
          ) : <div className="webstats-muted">No automated backup has run yet. (Set up below.)</div>}
        </div>
      </div>

      <div className="webstats-section">
        <h4>Apps <span>{apps.filter((a) => a.ok).length}/{apps.length} healthy</span></h4>
        <div className="health-apps">
          {apps.map((a) => (
            <div className={`health-app ${a.ok ? 'is-ok' : 'is-down'}`} key={a.key}>
              <div className="health-app-top"><span className="health-dot" /><span className="health-app-name">{a.name}</span><span className="health-app-code">{a.httpCode || '—'}{a.respMs ? ` · ${a.respMs}ms` : ''}</span></div>
              {a.container ? (
                <div className="health-app-meta">
                  <span className={`health-chip ${a.container.health === 'healthy' ? 'is-ok' : a.container.health === 'unhealthy' ? 'is-bad' : ''}`}>{a.container.status}{a.container.health && a.container.health !== 'none' ? ` · ${a.container.health}` : ''}</span>
                  <span>up {healthSince(a.container.started)}</span>
                  <span className={`health-restart ${a.container.restarts >= 5 ? 'is-warn' : ''}`}>{a.container.restarts} restart{a.container.restarts === 1 ? '' : 's'}</span>
                </div>
              ) : <div className="health-app-meta"><span className="health-chip">nginx static</span></div>}
            </div>
          ))}
        </div>
      </div>

      <div className="webstats-section">
        <h4>Supporting containers</h4>
        <div className="health-containers">
          {containers.map((c) => (
            <div className={`health-crow ${c.running ? 'is-ok' : 'is-down'}`} key={c.name}>
              <span className="health-dot" />
              <span className="health-crow-name">{c.name}</span>
              <span className={`health-chip ${c.health === 'healthy' ? 'is-ok' : c.health === 'unhealthy' ? 'is-bad' : ''}`}>{c.status}{c.health && c.health !== 'none' ? ` · ${c.health}` : ''}</span>
              <span className="health-crow-up">up {healthSince(c.started)}</span>
              <span className={`health-restart ${c.restarts >= 5 ? 'is-warn' : ''}`}>{c.restarts} restart{c.restarts === 1 ? '' : 's'}</span>
            </div>
          ))}
        </div>
        {apps.concat(containers).some((x) => (x.container?.restarts || x.restarts) >= 5) ? <div className="health-warn-note">One or more containers have restarted 5+ times — worth checking that service&rsquo;s logs.</div> : null}
      </div>

      {backups && backups.length ? (
        <div className="webstats-section">
          <h4>Backup history <span>last {backups.length}</span></h4>
          <div className="report-att-table">
            <div className="report-att-tr health-bk-head"><span>When</span><span>Result</span><span>What</span><span>Size</span><span>Target</span><span>Took</span></div>
            {backups.map((b, i) => (
              <div className="report-att-tr health-bk-row" key={i}>
                <span>{reportFmtDate(b.ts)} {new Date(b.ts).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}</span>
                <span className={b.ok ? 'health-ok-txt' : 'health-bad-txt'}>{b.ok ? '✓ OK' : '✗ Failed'}</span>
                <span title={b.detail}>{b.label || '—'}</span>
                <span>{healthBytes(b.sizeBytes)}</span>
                <span>{b.target}</span>
                <span>{b.durationMs ? `${Math.round(b.durationMs / 1000)}s` : '—'}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="webstats-foot">Snapshot {new Date(latest.ts).toLocaleString('en-ZA')} · collector runs every 5 min</div>
    </div>
  );
}

// Highlight the numbers inside AI-report sentences (R-amounts, percentages,
// positions, "48 vs 45" comparisons) so the figures jump out when scanning.
function AiRichText({ text }) {
  const parts = String(text || '').split(/(R ?[\d][\d\s,.]*|[+\-]?\d+(?:[.,]\d+)?%|\b\d[\d\s,.]*\d\b|\b\d+(?:\.\d+)?\b)/g);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <strong className="aireport-num" key={i}>{p}</strong> : p))}</>;
}

function AIAnalysisView({ isAdmin }) {
  const reports = useQuery(api.aiAnalysis.getReports, {});
  const startAnalysis = useMutation(api.aiAnalysis.startAnalysis);
  const [selectedId, setSelectedId] = useState(null);
  const [startErr, setStartErr] = useState('');
  const latest = reports && reports.length ? reports[0] : null;
  const effectiveId = selectedId || latest?.id || null;
  const report = useQuery(api.aiAnalysis.getReport, effectiveId ? { id: effectiveId } : 'skip');
  const running = Boolean(latest && latest.status === 'running');

  const onAnalyze = async () => {
    setStartErr('');
    try {
      const res = await startAnalysis({});
      if (res?.ok) setSelectedId(null); // jump to the new (latest) run
      else if (res?.reason === 'already_running') setStartErr('An analysis is already running — give it a minute.');
    } catch (e) { setStartErr(String(e?.message || e)); }
  };

  const fmtWhen = (ts) => new Date(ts).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const HEALTH = { good: ['On track', 'is-good'], warn: ['Needs attention', 'is-warn'], bad: ['Off track', 'is-bad'] };
  const SECTION_TITLES = { website: 'Website', seo: 'SEO', ads: 'Google Ads' };

  let parsed = null;
  if (report && report.status === 'done' && report.report) {
    try { parsed = JSON.parse(report.report); } catch { parsed = null; }
  }

  const head = (
    <header className="statspage-viewhead">
      <div><h2>AI Analysis</h2><p>Claude reads your GA4, Search Console and Google Ads data and tells you what to do next. Runs automatically every Monday 07:00.</p></div>
      <div className="webstats-controls">
        {isAdmin ? <button className="primary-button" type="button" onClick={onAnalyze} disabled={running}>{running ? 'Analysing…' : 'Analyze now'}</button> : null}
      </div>
    </header>
  );

  let inner;
  if (reports === undefined) {
    inner = <div className="webstats-empty">Loading…</div>;
  } else if (reports === null) {
    inner = <div className="webstats-empty">AI analysis is available to admins only.</div>;
  } else if (!reports.length) {
    inner = <div className="webstats-empty">
      <p>No analysis yet. The first one runs automatically on Monday morning — or kick one off now.</p>
      {isAdmin ? <button className="primary-button" type="button" onClick={onAnalyze}>Analyze now</button> : null}
      {startErr ? <p className="webstats-muted">{startErr}</p> : null}
    </div>;
  } else {
    const cur = report;
    let body = null;
    if (!cur) {
      body = <div className="webstats-empty">Loading report…</div>;
    } else if (cur.status === 'running') {
      body = <div className="webstats-empty aireport-running">
        <div className="aireport-spinner" aria-hidden="true" />
        <p>Claude is reading 8 weeks of Analytics, Search Console and Ads data and writing your report…</p>
        <p className="webstats-muted">This usually takes a minute or two. The page updates by itself when it&apos;s done.</p>
      </div>;
    } else if (cur.status === 'error') {
      const keyMissing = /ANTHROPIC_API_KEY/.test(cur.error);
      body = <div className="webstats-empty">
        <p>{keyMissing ? 'The Anthropic API key isn&apos;t set up on this backend yet.' : 'The analysis failed.'}</p>
        <p className="webstats-muted">{cur.error}</p>
        {isAdmin && !keyMissing ? <button className="ghost-button" type="button" onClick={onAnalyze}>Try again</button> : null}
      </div>;
    } else if (parsed) {
      body = <div className="aireport">
        <div className="aireport-summary">
          <h4>This week&apos;s headline</h4>
          <p><AiRichText text={parsed.summary} /></p>
        </div>
        {parsed.quickWins?.length ? <div className="aireport-wins">
          <h4>Quick wins</h4>
          <ul>{parsed.quickWins.map((w, i) => <li key={i}><AiRichText text={w} /></li>)}</ul>
        </div> : null}
        {(parsed.sections || []).map((s) => {
          const [healthLabel, healthClass] = HEALTH[s.health] || HEALTH.warn;
          return <div className="aireport-section" key={s.key || s.title}>
            <div className="aireport-section-head">
              <h4>{SECTION_TITLES[s.key] || s.title}</h4>
              <span className={`aireport-health ${healthClass}`}>{healthLabel}</span>
            </div>
            {s.findings?.length ? <ul className="aireport-findings">{s.findings.map((f, i) => <li key={i}><AiRichText text={f} /></li>)}</ul> : null}
            {s.recommendations?.length ? <div className="aireport-recs">
              {s.recommendations.map((r, i) => <div className="aireport-rec" key={i}>
                <div className="aireport-rec-head">
                  <strong>{r.action}</strong>
                  <span className="aireport-chips">
                    <span className={`aireport-chip impact-${r.impact}`}>{r.impact} impact</span>
                    <span className="aireport-chip effort">{r.effort} effort</span>
                  </span>
                </div>
                <p><AiRichText text={r.why} /></p>
              </div>)}
            </div> : null}
          </div>;
        })}
        <div className="webstats-foot"><span>{cur.model} · {cur.periodLabel} · ran {fmtWhen(cur.createdAt)}{cur.trigger === 'cron' ? ' (scheduled)' : ''}</span></div>
      </div>;
    } else {
      body = <div className="aireport"><div className="aireport-summary"><h4>Report</h4><pre className="aireport-raw">{cur.report}</pre></div></div>;
    }
    inner = <>
      {startErr ? <div className="webstats-muted aireport-starterr">{startErr}</div> : null}
      {reports.length > 1 ? <div className="aireport-history">
        {reports.map((r) => <button key={r.id} type="button"
          className={`aireport-hist-pill${r.id === effectiveId ? ' is-active' : ''}${r.status === 'error' ? ' is-error' : ''}`}
          onClick={() => setSelectedId(r.id)}
          title={r.status === 'error' ? r.error : r.periodLabel}>
          {r.trigger === 'cron' ? '🗓 ' : '⚡ '}{fmtWhen(r.createdAt)}{r.status === 'running' ? ' …' : r.status === 'error' ? ' ✕' : ''}
        </button>)}
      </div> : null}
      {body}
    </>;
  }

  return <div className="statspage-view">{head}{inner}</div>;
}

// ---------- Year-end special landing pages: visits, requests, conversions ----------
const OFFER_PAGE_LABELS = { '/year-end-360/': 'Year-End 360', '/year-end-photo-booths/': 'Year-End Photo Booths' };
function OfferStatsPanel({ range, periodLabel, isAdmin }) {
  const runPages = useAction(api.ga4.getOfferPageStats);
  const convex = useConvex();
  const [visits, setVisits] = useState(undefined);
  // Requests/conversions are fetched once per period / Refresh, not as a live
  // subscription: it re-ran on every board save while this tab sat open and
  // filled the backend on 20 Oct.
  const [quotes, setQuotes] = useState(undefined);
  const [quotesError, setQuotesError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setVisits(undefined);
    setQuotes(undefined);
    setQuotesError('');
    runPages(range).then((res) => { if (!cancelled) setVisits(res); }).catch((e) => { if (!cancelled) setVisits({ error: String(e?.message || e) }); });
    convex.query(api.websiteStats.getOfferStats, { startDate: range.startDate, endDate: range.endDate })
      .then((res) => { if (!cancelled) setQuotes(res); })
      .catch((e) => { if (!cancelled) { setQuotes(null); setQuotesError(String(e?.message || e)); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.startDate, range.endDate, refreshKey]);
  const visitFor = (path) => (visits && visits.pages ? visits.pages.find((p) => p.path === path) : null);
  const visitsNote = visits === undefined ? 'loading…' : visits?.error || visits?.connected === false ? 'Google Analytics not available' : '';
  const rows = (quotes && quotes.pages) || Object.entries(OFFER_PAGE_LABELS).map(([path, label]) => ({ path, label }));
  const n = (v) => (v === undefined || v === null ? '—' : Number(v).toLocaleString('en-ZA'));
  return (
    <section className="rt-section offer-panel">
      <div className="rt-section-head">
        <div><h3>Year-End Specials <span className="webstats-muted">({periodLabel})</span></h3><p className="webstats-muted">Visits from Google Analytics, requests and conversions from the dashboard. Converted = the request reached In Progress.</p></div>
        <button className="ghost-button" type="button" onClick={() => setRefreshKey((key) => key + 1)} disabled={quotes === undefined}>{quotes === undefined ? 'Refreshing...' : 'Refresh'}</button>
      </div>
      <div className="rt-table-wrap">
        <table className="rt-table">
          <thead><tr><th>Landing page</th><th>Visits</th><th>Page views</th><th>Quote requests</th><th>Converted</th><th>Conversion</th><th>Completed</th></tr></thead>
          <tbody>
            {rows.map((r) => { const v = visitFor(r.path); return (
              <tr key={r.path}>
                <td className="rt-name"><a href={`https://selfiebox.co.za${r.path}`} target="_blank" rel="noreferrer">{OFFER_PAGE_LABELS[r.path] || r.label}</a><div className="webstats-muted">{r.path}</div></td>
                <td className="rt-dur">{v ? n(v.sessions) : (visitsNote ? <span className="webstats-muted" title={visits?.detail || ''}>{visitsNote}</span> : '—')}</td>
                <td>{v ? n(v.pageViews) : '—'}</td>
                <td className="rt-dur">{quotes === undefined ? '…' : n(r.requests)}</td>
                <td className="rt-dur">{quotes === undefined ? '…' : n(r.converted)}</td>
                <td>{quotes === undefined || r.conversionPct === null || r.conversionPct === undefined ? '—' : `${r.conversionPct}%`}</td>
                <td>{quotes === undefined ? '…' : n(r.completed)}</td>
              </tr>
            ); })}
          </tbody>
        </table>
      </div>
      {quotesError ? <p className="report-caption">Couldn&apos;t load quote requests ({quotesError}). Try Refresh.</p> : null}
      {!isAdmin ? <p className="report-caption">Visits need an admin Google connection.</p> : null}
    </section>
  );
}

function AdsStatsView({ isAdmin, connectUrl, openConnect }) {
  const runAds = useAction(api.ads.getAdsStats);
  const [byPeriod, setByPeriod] = useState({});
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState('last7');

  // Google Ads GAQL needs absolute dates (SA timezone), unlike GA4's "6daysAgo".
  const rangeFor = (p) => {
    const zaDay = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
    const today = zaDay(0);
    if (p === 'today') return { startDate: today, endDate: today };
    if (p === 'last30') return { startDate: zaDay(29), endDate: today };
    if (p === 'launch') return { startDate: SITE_LAUNCH_DATE, endDate: today };
    return { startDate: zaDay(6), endDate: today };
  };

  const load = useCallback(async (p, force) => {
    setPeriod(p);
    if (!force && byPeriod[p] && !byPeriod[p].error) return;
    setLoading(true);
    try {
      const res = await runAds(rangeFor(p));
      setByPeriod((cur) => ({ ...cur, [p]: res }));
    } catch (e) {
      setByPeriod((cur) => ({ ...cur, [p]: { error: String(e?.message || e) } }));
    }
    setLoading(false);
  }, [runAds, byPeriod]);
  useEffect(() => { void load('last7', false); /* eslint-disable-next-line */ }, []);

  const data = byPeriod[period];
  const meta = STATS_PERIODS.find((x) => x[0] === period) || STATS_PERIODS[1];
  const periodLabel = meta[3];
  const fmtR = (n, dec = 0) => 'R ' + Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: dec, maximumFractionDigits: dec });

  const head = (
    <header className="statspage-viewhead">
      <div><h2>Google Ads</h2><p>Ad spend and performance from your Google Ads account.</p></div>
      <div className="webstats-controls">
        <div className="webstats-tabs">
          {STATS_PERIODS.map(([k, l]) => (
            <button key={k} type="button" className={period === k ? 'is-active' : ''} onClick={() => void load(k, false)}>{l}</button>
          ))}
        </div>
      </div>
    </header>
  );

  const reconnectBlock = (msg) => <div className="webstats-empty">
    <p>{msg}</p>
    {isAdmin ? <button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Reconnect Google</button> : <p className="webstats-muted">Ask an admin to reconnect.</p>}
    <button className="ghost-button" type="button" onClick={() => void load(period, true)}>Refresh</button>
  </div>;

  let inner;
  if (loading && !data) {
    inner = <div className="webstats-empty">Loading your Google Ads stats…</div>;
  } else if (data && data.connected === false && !data.tokenExpired) {
    inner = <div className="webstats-empty">
      <p>Connect Google to see your Ads performance here.</p>
      {isAdmin ? <button className="primary-button" type="button" disabled={!connectUrl} onClick={openConnect}>Connect Google</button> : <p className="webstats-muted">Ask an admin to connect.</p>}
      <button className="ghost-button" type="button" onClick={() => void load(period, true)}>Refresh</button>
    </div>;
  } else if (data && data.needsAdsScope) {
    inner = reconnectBlock('One-time step: reconnect Google to grant Ads access (adds the Google Ads permission to the existing connection).');
  } else if (data && data.tokenExpired) {
    inner = reconnectBlock('The Google connection expired — reconnect to refresh the data.');
  } else if (data && data.error) {
    inner = <div className="webstats-empty"><p>Couldn&apos;t load Google Ads stats.</p><p className="webstats-muted">{data.error}</p><button className="ghost-button" type="button" onClick={() => void load(period, true)}>Retry</button></div>;
  } else if (data && data.totals) {
    const t = data.totals;
    const kpis = [
      ['Spend', fmtR(t.cost)],
      ['Clicks', t.clicks.toLocaleString()],
      ['Impressions', t.impressions.toLocaleString()],
      ['CTR', `${(t.ctr * 100).toFixed(1)}%`],
      ['Conversions', Math.round(t.conversions).toLocaleString()],
      ['Cost / conv.', t.conversions ? fmtR(t.costPerConv, 2) : '—'],
    ];
    const maxSpendDay = Math.max(1, ...(data.trend || []).map((d) => d.cost));
    const maxDev = Math.max(1, ...(data.devices || []).map((d) => d.cost));
    const maxAge = Math.max(1, ...(data.ages || []).map((d) => d.cost));
    const maxGen = Math.max(1, ...(data.genders || []).map((d) => d.cost));
    const maxReg = Math.max(1, ...(data.regions || []).map((d) => d.cost));
    const breakdown = (title, rows, max) => <div className="webstats-section">
      <h4>{title} <span>{periodLabel}</span></h4>
      {rows?.length ? rows.map((r) => <div className="webstats-row" key={r.label}><div className="webstats-row-head"><span className="webstats-row-label">{r.label}</span><span className="webstats-row-val">{fmtR(r.cost)} · {r.clicks.toLocaleString()} clicks</span></div><div className="webstats-track"><span className="is-src" style={{ width: `${(r.cost / max) * 100}%` }} /></div></div>) : <div className="webstats-muted">No data for this period.</div>}
    </div>;
    inner = <div className={`webstats${loading ? ' is-refetching' : ''}`}>
      <div className="webstats-kpis">
        {kpis.map(([label, val]) => <div className="webstats-kpi" key={label}><div className="webstats-kpi-val">{val}</div><div className="webstats-kpi-label">{label}</div></div>)}
      </div>
      <div className="webstats-section">
        <h4>Daily spend <span>{periodLabel}</span></h4>
        <div className="webstats-bars">
          {(data.trend || []).map((d, i) => {
            const labelEvery = data.trend.length <= 12 ? 1 : Math.ceil(data.trend.length / 8);
            const showLabel = i % labelEvery === 0 || i === data.trend.length - 1;
            const dayLabel = d.label.length === 10 ? `${d.label.slice(8, 10)}/${d.label.slice(5, 7)}` : d.label;
            return <div className="webstats-bar" key={d.label + i} title={`${dayLabel} — ${fmtR(d.cost, 2)} · ${d.clicks} clicks · ${Math.round(d.conversions)} conv`}>
              <div className="webstats-bar-track">
                <div className="webstats-bar-fill" style={{ height: `${Math.max(3, (d.cost / maxSpendDay) * 100)}%` }}>
                  {d.cost ? <span className="webstats-bar-count">{Math.round(d.cost)}</span> : null}
                </div>
              </div>
              <span className="webstats-bar-label">{showLabel ? dayLabel : ''}</span>
            </div>;
          })}
        </div>
      </div>
      {data.campaigns?.length ? <div className="webstats-section">
        <h4>Campaigns <span>{periodLabel}</span></h4>
        <div className="ads-table-wrap"><table className="ads-table">
          <thead><tr><th>Campaign</th><th>Spend</th><th>Clicks</th><th>Impr.</th><th>Conv.</th><th>Cost/conv.</th></tr></thead>
          <tbody>{data.campaigns.map((c) => <tr key={c.name} className={c.status !== 'ENABLED' ? 'is-paused' : ''}>
            <td title={c.status !== 'ENABLED' ? `Status: ${c.status.toLowerCase()}` : ''}>{c.name}{c.status !== 'ENABLED' ? <span className="ads-status"> ({c.status.toLowerCase()})</span> : null}</td>
            <td>{fmtR(c.cost)}</td><td>{c.clicks.toLocaleString()}</td><td>{c.impressions.toLocaleString()}</td>
            <td>{Math.round(c.conversions).toLocaleString()}</td><td>{c.conversions ? fmtR(c.cost / c.conversions, 2) : '—'}</td>
          </tr>)}</tbody>
        </table></div>
      </div> : null}
      <div className="webstats-cols">
        {breakdown('By device', data.devices, maxDev)}
        {breakdown('By age', data.ages, maxAge)}
      </div>
      <div className="webstats-cols">
        {breakdown('By gender', data.genders, maxGen)}
        {breakdown('Top regions', data.regions, maxReg)}
      </div>
      <div className="webstats-foot">
        <span>Google Ads</span>
        <button className="ghost-button" type="button" onClick={() => void load(period, true)} disabled={loading}>{loading ? 'Refreshing...' : 'Refresh'}</button>
      </div>
    </div>;
  }

  return <div className="statspage-view">{head}<OfferStatsPanel range={rangeFor(period)} periodLabel={periodLabel} isAdmin={isAdmin} />{inner}</div>;
}

function ComingSoonView({ title, blurb }) {
  return <div className="statspage-view">
    <header className="statspage-viewhead"><div><h2>{title}</h2></div></header>
    <div className="statspage-soon-panel">
      <div className="statspage-soon-badge">Coming soon</div>
      <p>{blurb}</p>
    </div>
  </div>;
}

function ActivityEntry({ entry, title, eventName = '', eventKey = '', onEventClick = null }) {
  const clickableEvent = eventName && eventKey && typeof onEventClick === 'function';
  return <article className="activity-item" key={entry.id}><div className="activity-item-body"><p title={title}>{eventName ? <>{clickableEvent ? <button className="activity-event-link" type="button" onClick={() => onEventClick(eventKey)}><strong>{eventName}</strong></button> : <strong>{eventName}</strong>}{entry.text ? <> {entry.text}</> : null}</> : entry.text}</p><div className="activity-item-meta"><time>{entry.date}</time><span>-</span><span>{entry.user || 'Unknown user'}</span></div></div></article>;
}

// Themed dropdown that replaces the native <select> (whose popup the OS draws
// and won't dark-theme). Fully styled + closes on outside click / Escape.
function CustomSelect({ value, options, onChange, placeholder = 'Select', className = '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const current = options.find((o) => o.value === value);
  return (
    <div className={`custom-select ${open ? 'is-open' : ''} ${className}`.trim()} ref={ref}>
      <button type="button" className="custom-select-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{current ? current.label : placeholder}</span>
        <svg className="custom-select-caret" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <div className="custom-select-menu" role="listbox">
          {options.map((o) => (
            <button type="button" key={o.value} role="option" aria-selected={o.value === value}
              className={`custom-select-option ${o.value === value ? 'is-selected' : ''}`}
              onClick={() => { onChange(o.value); setOpen(false); }}>
              <span className="custom-select-check">{o.value === value ? '✓' : ''}</span>
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CustomSingleTag({ value, styles, width, placeholder = 'Select' }) {
  const sizing = { width: '100%', minWidth: '100%', maxWidth: '100%', boxSizing: 'border-box' };
  // No value -> render an invisible (but still clickable) empty slot instead of a
  // filled placeholder pill, so blank cells blend into the row in both themes.
  if (!value) {
    return <span className="custom-single-pill custom-single-empty" style={sizing} />;
  }
  const resolved = styles[value] || { background: '#d6d6d6', color: '#223042' };
  return <span className="custom-single-pill" style={{ ...resolved, ...sizing }}>{value}</span>;
}

function Tag({ value, label, styles, width, placeholder = 'Select', className = '' }) {
  const baseStyle = width ? { width, minWidth: width, maxWidth: width, boxSizing: 'border-box' } : undefined;
  if (!value) {
    return <span className={["tag", "tag-empty", className].join(" ").trim()} style={baseStyle}>{placeholder}</span>;
  }
  const resolved = styles[value] || { background: '#d6d6d6', color: '#223042' };
  return <span className={["tag", className].join(" ").trim()} style={baseStyle ? { ...resolved, ...baseStyle } : resolved}>{label ?? value}</span>;
}

function formatRole(value) {
  const found = ROLE_OPTIONS.find((role) => role === value);
  return found ? found.charAt(0).toUpperCase() + found.slice(1) : value;
}

function getInitials(value) {
  return String(value || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase() || 'SB';
}

function abbreviateLabel(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 7).toUpperCase();
}

function sanitizeProductLabel(value) {
  const text = String(value || '');
  const normalizedDegree = '360' + String.fromCharCode(176);
  return text
    .replace(/360\\u00C2\\u00B0/g, normalizedDegree)
    .replace(/360\\uFFFD/g, normalizedDegree)
    .replace(/360\?/g, normalizedDegree)
    .replace(/360°°/g, normalizedDegree)
    .replace(/\b360(?=\s)/g, normalizedDegree)
    .replace(/\s+/g, ' ')
    .trim();
}

function getProductIdentity(option) {
  return option?.optionKey || option?.abbreviation || '';
}

function getProductStoredValue(option) {
  return option?.abbreviation || option?.optionKey || '';
}

function isPreviewImage(file) {
  return file?.type === 'Image' || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file?.name || '');
}

function isPreviewPdf(file) {
  return file?.type === 'PDF' || /\.pdf$/i.test(file?.name || '');
}

function formatExportValue(columnKey, event, lookups) {
  if (columnKey === 'digitalOnly') return event.digitalOnly ? 'Yes' : '';
  if (columnKey === 'date') return formatDateDisplay(event.date);
  if (columnKey === 'branch') return (event.branch || []).map((item) => lookups.branchFullNames[item] || item).join(', ');
  if (columnKey === 'products') return (event.products || []).map((item) => lookups.productFullNames[item] || item).join(', ');
  if (columnKey === 'attendants') return (event.attendants || []).join(', ');
  if (lookups.column?.isCustom) {
    const customValue = (event.customFields || {})[columnKey];
    if (lookups.column.type === 'date') return formatDateDisplay(String(customValue || ''));
    if (Array.isArray(customValue)) return customValue.join(', ');
    return customValue == null ? '' : String(customValue);
  }
  return event[columnKey] == null ? '' : String(event[columnKey]);
}

function buildExportCell(column, event, lookups) {
  const value = formatExportValue(column.key, event, { ...lookups, column });
  const style = getExportCellStyle(column, event, lookups);
  return { value, style };
}

function getExportCellStyle(column, event, lookups) {
  if (column.key === 'hours') {
    return { align: 'Center' };
  }
  if (column.key === 'branch') {
    const firstBranch = (event.branch || [])[0];
    return firstBranch ? lookups.branchStyles[firstBranch] || null : null;
  }
  if (column.key === 'products') {
    const firstProduct = (event.products || [])[0];
    return firstProduct ? lookups.productStyles[firstProduct] || null : null;
  }
  if (column.key === 'status') {
    return lookups.statusStyles[event.status] || null;
  }
  if (['paymentStatus', 'accounts', 'vinyl', 'gsAi', 'imagesSent', 'snappic'].includes(column.key)) {
    return lookups.managedSingleStyles[column.key]?.[event[column.key]] || null;
  }
  if (column.key === 'attendants') {
    const firstAttendant = (event.attendants || [])[0];
    return firstAttendant ? lookups.attendantStyles[firstAttendant] || null : null;
  }
  if (column.isCustom) {
    const customValue = (event.customFields || {})[column.key];
    if (column.type === 'singleItem' && typeof customValue === 'string') {
      return lookups.customItemStyles[column.key]?.[customValue] || null;
    }
    if (column.type === 'multiItem' && Array.isArray(customValue) && customValue.length) {
      return lookups.customItemStyles[column.key]?.[customValue[0]] || null;
    }
  }
  return null;
}

function isPastEvent(event) {
  const value = String(event?.date || '').trim();
  if (!value) {
    return false;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const isoMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const eventDate = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return eventDate < today;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  parsed.setHours(0, 0, 0, 0);
  return parsed < today;
}

function isPastMonth(monthName, workspaceYear) {
  const monthIndex = monthNames.indexOf(monthName);
  if (monthIndex === -1) {
    return false;
  }

  const monthEnd = new Date(workspaceYear, monthIndex + 1, 0);
  monthEnd.setHours(23, 59, 59, 999);
  return monthEnd < new Date();
}

function orderColumnsAfterPayment(columns, savedOrder) {
  const paymentIndex = columns.findIndex((column) => column.key === 'accounts');
  if (paymentIndex === -1) {
    return columns;
  }

  const fixedColumns = columns.slice(0, paymentIndex + 1);
  const movableColumns = columns.slice(paymentIndex + 1);
  const movableByKey = new Map(movableColumns.map((column) => [column.key, column]));
  const ordered = [];

  (savedOrder || []).forEach((key) => {
    const column = movableByKey.get(key);
    if (column) {
      ordered.push(column);
      movableByKey.delete(key);
    }
  });

  return [...fixedColumns, ...ordered, ...movableColumns.filter((column) => movableByKey.has(column.key))];
}

function normalizeHexColor(value, fallback = 'FFFFFF') {
  const cleaned = String(value || '').trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return fallback;
  }
  return cleaned.toUpperCase();
}

async function buildWorkbookXlsxBuffer({ sheets, columns }) {
  const ExcelJSModule = await import('exceljs');
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SelfieBox Events Platform';
  workbook.created = new Date();

  sheets.forEach((sheet) => {
    const worksheet = workbook.addWorksheet(sheet.name.slice(0, 31));
    worksheet.columns = columns.map((column) => ({
      header: column.label,
      key: column.key,
      width: Math.max(10, Math.round(column.width / 7.2)),
    }));

    const headerRow = worksheet.getRow(1);
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FF26427B' }, name: 'Calibri', size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF1FF' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD6DEEB' } },
        left: { style: 'thin', color: { argb: 'FFD6DEEB' } },
        bottom: { style: 'thin', color: { argb: 'FFD6DEEB' } },
        right: { style: 'thin', color: { argb: 'FFD6DEEB' } },
      };
    });

    sheet.rows.forEach((row) => {
      const worksheetRow = worksheet.addRow(row.map((cell) => cell.value));
      worksheetRow.height = 20;
      row.forEach((cell, index) => {
        const worksheetCell = worksheetRow.getCell(index + 1);
        worksheetCell.alignment = {
          vertical: 'middle',
          horizontal: cell.style?.align?.toLowerCase() === 'center' ? 'center' : 'left',
          wrapText: true,
        };
        worksheetCell.border = {
          top: { style: 'thin', color: { argb: 'FFD6DEEB' } },
          left: { style: 'thin', color: { argb: 'FFD6DEEB' } },
          bottom: { style: 'thin', color: { argb: 'FFD6DEEB' } },
          right: { style: 'thin', color: { argb: 'FFD6DEEB' } },
        };
        if (cell.style?.background) {
          worksheetCell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: `FF${normalizeHexColor(cell.style.background)}` },
          };
        }
        if (cell.style?.color) {
          worksheetCell.font = {
            color: { argb: `FF${normalizeHexColor(cell.style.color, '233142')}` },
            name: 'Calibri',
            size: 10,
            bold: true,
          };
        } else {
          worksheetCell.font = { name: 'Calibri', size: 10 };
        }
      });
    });

    worksheet.views = [{ state: 'frozen', ySplit: 1 }];
    worksheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, sheet.rows.length + 1), column: columns.length },
    };
  });

  return workbook.xlsx.writeBuffer();
}

function downloadWorkbookFile(filename, contents) {
  const blob = new Blob([contents], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  downloadBlobFile(filename, blob, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

function downloadBlobFile(filename, blob, type = 'application/octet-stream') {
  const safeBlob = blob instanceof Blob ? blob : new Blob([blob], { type });
  const url = URL.createObjectURL(safeBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatTurnoverCurrency(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return String(value);
  }
  return numeric.toLocaleString('en-ZA', {
    maximumFractionDigits: 0,
  });
}

function formatTurnoverGrowthPct(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return String(value);
  }
  return `${(numeric * 100).toFixed(1)}%`;
}

function parseTurnoverNetProfitPct(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 0.7;
  }
  return Math.max(0, parsed) / 100;
}

function calculateTurnoverNetProfit(total, netProfitRatio) {
  const numeric = Number(total);
  if (!Number.isFinite(numeric)) {
    return '';
  }
  return numeric * netProfitRatio;
}

// Regions that are not part of Combined (which stays GP + CT). Their earlier
// years come from TURNOVER_HISTORY_DATA when a section exists (KZN: 2024-2025
// from Johan's stats sheet); otherwise only this year's live figures show.
const TURNOVER_LIVE_ONLY_REGIONS = [
  { value: 'kzn', label: 'KwaZulu-Natal' },
  { value: 'nw', label: 'North West' },
];

function buildTurnoverRows(regionKey, liveTurnoverRecords = {}, netProfitPct = 70) {
  const isLiveOnlyRegion = TURNOVER_LIVE_ONLY_REGIONS.some((option) => option.value === regionKey);
  const region = TURNOVER_HISTORY_DATA.sections[regionKey]
    || (isLiveOnlyRegion ? { rows: [] } : TURNOVER_HISTORY_DATA.sections.combined);
  const liveRegionRows = liveTurnoverRecords?.regions?.[regionKey] || {};
  const currentDate = new Date();
  const currentYear = currentDate.getFullYear();
  const currentMonthIndex = currentDate.getMonth();
  const monthKeys = TURNOVER_HISTORY_DATA.months;
  const netProfitRatio = parseTurnoverNetProfitPct(netProfitPct);
  const historicalRows = (region.rows || []).map((row) => ({
    ...row,
    key: `historical-${regionKey}-${row.year}`,
    label: String(row.year),
    rowType: 'year',
    months: { ...row.months },
    noEvents: '-',
    nettProfit: calculateTurnoverNetProfit(row.total, netProfitRatio),
  }));
  const liveYears = Object.keys(liveRegionRows)
    .map((year) => Number(year))
    .filter((year) => Number.isFinite(year) && year >= 2026 && (!isLiveOnlyRegion || year === currentYear))
    .sort((left, right) => left - right);

  const dynamicRows = liveYears.map((year) => {
    const yearRecord = liveRegionRows[year] || liveRegionRows[String(year)] || {};
    const months = Object.fromEntries(
      TURNOVER_HISTORY_DATA.months.map((month) => [month, Number(yearRecord.months?.[month] || 0)])
    );
    return {
      year,
      key: `live-${regionKey}-${year}`,
      label: String(year),
      rowType: 'year',
      months,
      total: Number(yearRecord.total || 0),
      growthPct: null,
      growthRand: null,
      noEvents: year === 2026 ? (yearRecord.noEvents ?? '') : '',
      nettProfit: calculateTurnoverNetProfit(Number(yearRecord.total || 0), netProfitRatio),
    };
  });

  const merged = [...historicalRows.filter((row) => row.year < 2026), ...dynamicRows].sort((left, right) => {
    if (typeof left.year !== 'number') return 1;
    if (typeof right.year !== 'number') return -1;
    return left.year - right.year;
  });

  const decorated = merged.map((row, index) => {
    const previous = merged[index - 1];
    const isCurrentYear = typeof row.year === 'number' && row.year === currentYear;
    const currentTotal = isCurrentYear
      ? monthKeys.slice(0, currentMonthIndex + 1).reduce((sum, month) => sum + Number(row.months?.[month] || 0), 0)
      : Number(row.total);
    const previousTotal = Number.isFinite(Number(previous?.year)) && isCurrentYear
      ? monthKeys.slice(0, currentMonthIndex + 1).reduce((sum, month) => sum + Number(previous?.months?.[month] || 0), 0)
      : Number(previous?.total);
    const growthRand = Number.isFinite(previousTotal) ? currentTotal - previousTotal : row.growthRand;
    const growthPct = Number.isFinite(previousTotal) && previousTotal !== 0 ? growthRand / previousTotal : row.growthPct;
    return {
      ...row,
      comparisonTotal: currentTotal,
      growthRand: Number.isFinite(growthRand) ? growthRand : row.growthRand,
      growthPct: Number.isFinite(growthPct) ? growthPct : row.growthPct,
      growthPctDisplay: formatTurnoverGrowthPct(Number.isFinite(growthPct) ? growthPct : row.growthPct),
      nettProfit: calculateTurnoverNetProfit(row.total, netProfitRatio),
    };
  });

  let bestEver = { month: '', value: -Infinity, key: '' };
  const decoratedWithHighlights = decorated.map((row) => {
    if (row.rowType !== 'year') {
      return row;
    }
    let bestMonth = '';
    let bestValue = -Infinity;
    monthKeys.forEach((month) => {
      const numeric = Number(row.months?.[month] || 0);
      if (numeric > bestValue) {
        bestValue = numeric;
        bestMonth = month;
      }
      if (numeric > bestEver.value) {
        bestEver = { month, value: numeric, key: row.key };
      }
    });
    return {
      ...row,
      bestMonth,
    };
  }).map((row) => ({
    ...row,
    bestEverMonth: row.key === bestEver.key ? bestEver.month : '',
  }));

  const yearRows = decoratedWithHighlights.filter((row) => row.rowType === 'year');
  const latestYearRow = yearRows.at(-1);
  const previousYearRow = yearRows.at(-2);
  if (!latestYearRow || !previousYearRow || typeof latestYearRow.year !== 'number' || latestYearRow.year < 2026) {
    return decoratedWithHighlights;
  }

  const diffMonths = Object.fromEntries(
    monthKeys.map((month) => {
      const latestValue = Number(latestYearRow.months?.[month] || 0);
      const previousValue = Number(previousYearRow.months?.[month] || 0);
      return [month, latestValue - previousValue];
    })
  );

  const diffPctMonths = Object.fromEntries(
    monthKeys.map((month, index) => {
      if (latestYearRow.year === currentYear && index > currentMonthIndex) {
        return [month, ''];
      }
      const latestValue = Number(latestYearRow.months?.[month] || 0);
      const previousValue = Number(previousYearRow.months?.[month] || 0);
      if (!previousValue) {
        return [month, ''];
      }
      return [month, (latestValue - previousValue) / previousValue];
    })
  );

  const latestComparisonTotal = Number(latestYearRow.comparisonTotal ?? latestYearRow.total ?? 0);
  const previousComparisonTotal = latestYearRow.year === currentYear
    ? monthKeys.slice(0, currentMonthIndex + 1).reduce((sum, month) => sum + Number(previousYearRow.months?.[month] || 0), 0)
    : Number(previousYearRow.total || 0);
  const totalDiffPct = previousComparisonTotal ? (latestComparisonTotal - previousComparisonTotal) / previousComparisonTotal : null;
  const totalsRowTotal = yearRows.reduce((sum, row) => sum + Number(row.total || 0), 0);

  return [
    ...decoratedWithHighlights,
      {
        key: `diff-${regionKey}-${latestYearRow.year}`,
        label: 'Difference',
        rowType: 'diff',
        months: diffMonths,
        total: null,
        growthPct: null,
        growthPctDisplay: '',
        growthRand: null,
        nettProfit: '',
        noEvents: '',
      },
      {
        key: `diff-pct-${regionKey}-${latestYearRow.year}`,
        label: '-',
        rowType: 'diffPct',
        months: diffPctMonths,
        total: null,
        growthPct: totalDiffPct,
        growthPctDisplay: totalDiffPct === null ? '' : formatTurnoverGrowthPct(totalDiffPct),
        growthRand: null,
        nettProfit: '',
        noEvents: '',
      },
      {
        key: `totals-${regionKey}`,
        label: 'Totals',
        rowType: 'totals',
        months: Object.fromEntries(monthKeys.map((month) => [month, ''])),
        total: totalsRowTotal,
        growthPct: null,
        growthPctDisplay: '',
        growthRand: null,
        nettProfit: calculateTurnoverNetProfit(totalsRowTotal, netProfitRatio),
        noEvents: '',
      },
  ];
}

// Hours keep their fraction (4.5 Hrs -> 4.5, 18:30-22:00 -> 3.5), rounded to the
// nearest quarter hour; the rate table pays fractions pro rata. Until 2026-09-23
// everything was rounded UP to the next whole hour.
function roundCommissionHours(hours) {
  return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 4) / 4 : 0;
}

function parseCommissionHours(value) {
  const text = String(value || '').trim();
  if (!text) {
    return 0;
  }

  const normalized = text.replace(/\u2013|\u2014/g, '-').toLowerCase();
  const numericMatch = normalized.match(/(\d+(?:[.,]\d+)?)\s*(?:hr|hrs|hour|hours)\b/) || normalized.match(/^(\d+(?:[.,]\d+)?)$/);
  if (numericMatch) {
    // "4.5 Hrs", "4,5 hours" or just "4" (a bare number used to count as 0 hours)
    return roundCommissionHours(Number(numericMatch[1].replace(',', '.')));
  }

  const timeRangeMatch = normalized.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (timeRangeMatch) {
    const startMinutes = Number(timeRangeMatch[1]) * 60 + Number(timeRangeMatch[2]);
    let endMinutes = Number(timeRangeMatch[3]) * 60 + Number(timeRangeMatch[4]);
    if (endMinutes < startMinutes) {
      endMinutes += 24 * 60;
    }
    return roundCommissionHours((endMinutes - startMinutes) / 60);
  }

  return 0;
}

function parseCommissionTimeRange(value) {
  const text = String(value || '').trim();
  if (!text) {
    return null;
  }

  const normalized = text.replace(/\u2013|\u2014/g, '-').toLowerCase();
  const timeRangeMatch = normalized.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!timeRangeMatch) {
    return null;
  }

  const startMinutes = Number(timeRangeMatch[1]) * 60 + Number(timeRangeMatch[2]);
  let endMinutes = Number(timeRangeMatch[3]) * 60 + Number(timeRangeMatch[4]);
  if (endMinutes < startMinutes) {
    endMinutes += 24 * 60;
  }

  return { startMinutes, endMinutes };
}

function parseCommissionDate(dateString) {
  const value = String(dateString || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getPreviousMonthName(month) {
  const monthIndex = monthNames.indexOf(month);
  if (monthIndex <= 0) {
    return monthNames[11];
  }
  return monthNames[monthIndex - 1];
}

function getFullTimeCommissionRange(month, year) {
  const monthIndex = monthNames.indexOf(month);
  if (monthIndex < 0) {
    return null;
  }
  return {
    start: new Date(year, monthIndex - 1, 26),
    end: new Date(year, monthIndex, 25, 23, 59, 59, 999),
  };
}

function isEventInCommissionPeriod(event, month, year, period, isFullTimeEmployee = false) {
  const eventDate = parseCommissionDate(event?.date);
  if (!eventDate) {
    return false;
  }

  if (isFullTimeEmployee) {
    const range = getFullTimeCommissionRange(month, year);
    if (!range) {
      return false;
    }
    return eventDate >= range.start && eventDate <= range.end;
  }

  const monthIndex = monthNames.indexOf(month);
  if (monthIndex < 0 || eventDate.getFullYear() !== year || eventDate.getMonth() !== monthIndex) {
    return false;
  }

  const day = eventDate.getDate();
  if (period === 'firstHalf') {
    return day <= 15;
  }
  if (period === 'secondHalf') {
    return day >= 16;
  }
  return true;
}

// Rows used to keep the time range in "hours" ("13:00 - 16:00"); newer rows keep
// the duration there ("4.5 Hrs") and the range in the separate "time" column.
// Both layouts are read here.
function getCommissionTimeText(event) {
  if (parseCommissionTimeRange(event?.time)) return String(event.time).trim();
  if (parseCommissionTimeRange(event?.hours)) return String(event.hours).trim();
  return '';
}

function getCommissionTotalHours(event) {
  const fromHours = parseCommissionHours(event?.hours);
  return fromHours > 0 ? fromHours : parseCommissionHours(event?.time);
}

function getAutomaticCommissionHours(event, isFullTimeEmployee = false) {
  const totalHours = getCommissionTotalHours(event);
  if (!isFullTimeEmployee) {
    return totalHours;
  }

  // Full-time staff: only the part of the event outside 08:00-17:00 on a
  // weekday counts. Without a time range the duration is used as-is.
  const eventDate = parseCommissionDate(event?.date);
  const timeRange = parseCommissionTimeRange(event?.time) || parseCommissionTimeRange(event?.hours);
  if (!eventDate || !timeRange) {
    return totalHours;
  }

  const weekday = eventDate.getDay();
  if (weekday === 0 || weekday === 6) {
    return totalHours;
  }

  const totalMinutes = Math.max(0, timeRange.endMinutes - timeRange.startMinutes);
  const workdayStart = 8 * 60;
  const workdayEnd = 17 * 60;
  const overlapStart = Math.max(timeRange.startMinutes, workdayStart);
  const overlapEnd = Math.min(timeRange.endMinutes, workdayEnd);
  const overlapMinutes = Math.max(0, overlapEnd - overlapStart);
  const payableMinutes = Math.max(0, totalMinutes - overlapMinutes);

  return roundCommissionHours(payableMinutes / 60);
}

const DEFAULT_COMMISSION_RATES = {
  twoHours: 500,
  threeHours: 550,
  fourHours: 600,
  fiveHours: 650,
  sixPlusHours: 1000,
  perKmRate: 3,
};

function normalizeCommissionRates(rates) {
  return {
    twoHours: typeof rates?.twoHours === 'number' ? rates.twoHours : DEFAULT_COMMISSION_RATES.twoHours,
    threeHours: typeof rates?.threeHours === 'number' ? rates.threeHours : DEFAULT_COMMISSION_RATES.threeHours,
    fourHours: typeof rates?.fourHours === 'number' ? rates.fourHours : DEFAULT_COMMISSION_RATES.fourHours,
    fiveHours: typeof rates?.fiveHours === 'number' ? rates.fiveHours : DEFAULT_COMMISSION_RATES.fiveHours,
    sixPlusHours: typeof rates?.sixPlusHours === 'number' ? rates.sixPlusHours : DEFAULT_COMMISSION_RATES.sixPlusHours,
    perKmRate: typeof rates?.perKmRate === 'number' ? rates.perKmRate : DEFAULT_COMMISSION_RATES.perKmRate,
  };
}

// "4.5" or "4,5" typed into an hours box -> 4.5
function parseCommissionHoursInput(value) {
  const parsed = Number(String(value ?? '').trim().replace(',', '.'));
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function calculateCommissionAmount(hoursPayable, rates = DEFAULT_COMMISSION_RATES) {
  const normalizedRates = normalizeCommissionRates(rates);
  const hours = parseCommissionHoursInput(hoursPayable);
  if (hours <= 0) return 0;
  if (hours <= 2) return normalizedRates.twoHours;
  if (hours >= 6) return normalizedRates.sixPlusHours;
  const bracket = [null, null, normalizedRates.twoHours, normalizedRates.threeHours, normalizedRates.fourHours, normalizedRates.fiveHours, normalizedRates.sixPlusHours];
  const lower = Math.floor(hours);
  const fraction = hours - lower;
  if (fraction === 0) return bracket[lower];
  // Half hours pay pro rata: 4.5 h = the 4-hour rate plus half the step up to the 5-hour rate.
  return Math.round(bracket[lower] + (bracket[lower + 1] - bracket[lower]) * fraction);
}

function calculateCommissionTotals(rows) {
  return rows.reduce((totals, row) => {
    totals.amount += Number(row.amount) || 0;
    totals.car += Number(row.car) || 0;
    totals.travel += Number(row.travel) || 0;
    totals.grand = totals.amount + totals.car + totals.travel;
    return totals;
  }, { amount: 0, car: 0, travel: 0, grand: 0 });
}

function getCommissionPeriodLabel(month, year, period, isFullTimeEmployee = false) {
  if (isFullTimeEmployee) {
    const range = getFullTimeCommissionRange(month, year);
    if (!range) {
      return `${month} ${year}`;
    }
    return `${range.start.getDate()} ${monthNames[range.start.getMonth()]} ${range.start.getFullYear()} - ${range.end.getDate()} ${monthNames[range.end.getMonth()]} ${range.end.getFullYear()}`;
  }
  const monthLabel = `${month} ${year}`;
  if (period === 'firstHalf') {
    return `1-15 ${monthLabel}`;
  }
  if (period === 'secondHalf') {
    return `16-end ${monthLabel}`;
  }
  return `All ${monthLabel}`;
}

function sanitizeFilenamePart(value, fallback = 'Sheet') {
  const cleaned = String(value || '')
    .trim()
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || fallback;
}

function buildCommissionPdfFilename(month, year, period, attendant, isFullTimeEmployee = false) {
  const periodLabel = sanitizeFilenamePart(
    isFullTimeEmployee
      ? `26th prev month to 25th ${month} ${year}`
      : period === 'firstHalf'
        ? `15th ${month} ${year}`
        : period === 'secondHalf'
          ? `Month-end ${month} ${year}`
          : `Whole Month ${month} ${year}`,
    'Period'
  );
  return `Commission_${sanitizeFilenamePart(attendant, 'Attendant')}_${periodLabel}.pdf`;
}

function buildMonthDateKey(month, year, day) {
  const monthIndex = monthNames.indexOf(month);
  if (monthIndex < 0) {
    return '';
  }
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function shiftMonthDate(currentDate, month, year, direction) {
  if (!currentDate) {
    return '';
  }
  const monthIndex = monthNames.indexOf(month);
  if (monthIndex < 0) {
    return '';
  }
  const nextDate = new Date(`${currentDate}T00:00:00`);
  nextDate.setDate(nextDate.getDate() + direction);
  if (nextDate.getFullYear() !== year || nextDate.getMonth() !== monthIndex) {
    return '';
  }
  return `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-${String(nextDate.getDate()).padStart(2, '0')}`;
}

function parseLogisticsTimeRange(value) {
  const text = String(value || '').trim().replace(/\u2013|\u2014/g, '-');
  if (!text) {
    return null;
  }
  const timeRangeMatch = text.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!timeRangeMatch) {
    return null;
  }
  const startMinutes = Number(timeRangeMatch[1]) * 60 + Number(timeRangeMatch[2]);
  let endMinutes = Number(timeRangeMatch[3]) * 60 + Number(timeRangeMatch[4]);
  if (endMinutes < startMinutes) {
    endMinutes += 24 * 60;
  }
  return {
    startMinutes: Math.max(0, Math.min(startMinutes, 1439)),
    endMinutes: Math.max(startMinutes + 1, Math.min(endMinutes, 1440)),
  };
}

function getLogisticsPalette(index) {
  const hue = Math.round((index * 137.508) % 360);
  return {
    background: `hsl(${hue} 78% 46%)`,
    color: '#ffffff',
  };
}

function getCommissionRoutePoint(location) {
  if (typeof location?.lat === 'number' && typeof location?.lng === 'number') {
    return { lat: location.lat, lng: location.lng };
  }
  if (typeof location?.locationLat === 'number' && typeof location?.locationLng === 'number') {
    return { lat: location.locationLat, lng: location.locationLng };
  }
  const address = String(location?.address || location?.location || '').trim();
  return address || null;
}

function canAutoCalculateCommissionRoute(event, origin) {
  return Boolean(getCommissionRoutePoint(origin) && getCommissionRoutePoint(event));
}

async function calculateCommissionRoundTripKm(event, origin) {
  const originPoint = getCommissionRoutePoint(origin);
  const eventPoint = getCommissionRoutePoint(event);
  if (!originPoint || !eventPoint) {
    return 0;
  }
  const google = await loadGoogleMapsApi();
  if (!google?.maps?.DirectionsService) {
    return 0;
  }
  const directionsService = new google.maps.DirectionsService();
  const response = await directionsService.route({
    origin: originPoint,
    destination: originPoint,
    waypoints: [{ location: eventPoint, stopover: true }],
    travelMode: google.maps.TravelMode.DRIVING,
    optimizeWaypoints: false,
    provideRouteAlternatives: false,
    unitSystem: google.maps.UnitSystem.METRIC,
  });
  const totalMeters = (response?.routes?.[0]?.legs || []).reduce((sum, leg) => sum + (Number(leg?.distance?.value) || 0), 0);
  return Math.max(0, Math.round(totalMeters / 1000));
}

function calculateCommissionTravel(km, rates = DEFAULT_COMMISSION_RATES) {
  const normalizedRates = normalizeCommissionRates(rates);
  return Math.max(0, Math.round((Number(km) || 0) * normalizedRates.perKmRate));
}

async function exportCommissionPdf({ month, year, period, attendant, isFullTimeEmployee = false, rows, totals }) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'landscape' });
  const left = 44;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const colX = {
    event: left,
    date: 238,
    times: 302,
    hours: 386,
    amount: 432,
    car: 488,
    km: 544,
    travel: 598,
    note: 664,
  };
  let y = 56;

  const ensureSpace = (needed = 20) => {
    if (y + needed <= pageHeight - 70) {
      return;
    }
    doc.addPage();
    y = 56;
  };
  const summaryTotals = totals || calculateCommissionTotals(rows);
  const periodLabel = getCommissionPeriodLabel(month, year, period, isFullTimeEmployee);
  const formatCommissionCurrency = (value) => currencyFormatter.format(Number(value) || 0);
  const truncatePdfText = (value, maxLength) => {
    const text = String(value || '-').trim();
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(`SelfieBox commission sheet for: ${attendant || '-'}`, left, y);
  y += 22;

  doc.setFontSize(12);
  doc.text(periodLabel, left, y);
  y += 24;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Event', colX.event, y);
  doc.text('Date', colX.date, y);
  doc.text('Times', colX.times, y);
  doc.text('Hrs', colX.hours, y);
  doc.text('Comm', colX.amount, y);
  doc.text('Car', colX.car, y);
  doc.text('KM', colX.km, y);
  doc.text('Travel', colX.travel, y);
  doc.text('Note', colX.note, y);
  y += 8;
  doc.setLineWidth(0.8);
  doc.line(left, y, pageWidth - left, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  rows.forEach((row) => {
    ensureSpace(40);
    doc.setFontSize(10);
    doc.setTextColor(27, 34, 48);
    doc.text(truncatePdfText(row.eventLabel || row.eventName || '-', 33), colX.event, y);
    doc.setFontSize(8);
    doc.setTextColor(108, 119, 138);
    doc.text(truncatePdfText(row.addressLabel || 'No address set', 40), colX.event, y + 11);
    doc.setFontSize(10);
    doc.setTextColor(27, 34, 48);
    doc.text(formatDateDisplay(row.date || '') || '-', colX.date, y);
    doc.text(String(row.times || row.hours || '-').slice(0, 18), colX.times, y);
    doc.text(String(row.hoursPayable ?? 0), colX.hours + 16, y, { align: 'right' });
    doc.text(String(row.amount ?? 0), colX.amount + 22, y, { align: 'right' });
    doc.text(String(row.car ?? 0), colX.car + 16, y, { align: 'right' });
    doc.text(String(row.km ?? 0), colX.km + 12, y, { align: 'right' });
    doc.text(String(row.travel ?? 0), colX.travel + 20, y, { align: 'right' });
    doc.text(truncatePdfText(row.note || '-', 32), colX.note, y);
    y += 28;
  });

  ensureSpace(118);
  y += 14;
  doc.line(left, y, pageWidth - left, y);
  y += 18;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Commission: ${formatCommissionCurrency(summaryTotals.amount)}`, left, y);
  doc.text(`Vehicle compensation: ${formatCommissionCurrency(summaryTotals.car)}`, left + 190, y);
  doc.text(`Travel Compensation: ${formatCommissionCurrency(summaryTotals.travel)}`, left + 400, y);
  y += 20;
  doc.setFont('helvetica', 'bold');
  doc.text(`Total: ${formatCommissionCurrency(summaryTotals.grand)}`, left, y);
  y += 40;
  doc.line(left, y, left + 180, y);
  doc.line(left + 240, y, left + 360, y);
  y += 14;
  doc.setFontSize(10);
  doc.text('Signature', left, y);
  doc.text('Date', left + 240, y);

  const fileName = buildCommissionPdfFilename(month, year, period, attendant, isFullTimeEmployee);
  const blob = doc.output('blob');
  return { blob, fileName };
}

async function exportCommissionSummaryPdf({ month, year, period, rows }) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const periodLabel = getCommissionPeriodLabel(month, year, period);
  const left = 40;
  let y = 48;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`Commission totals for ${periodLabel}`, left, y);
  y += 26;

  doc.setFontSize(11);
  rows.forEach((row) => {
    doc.setFont('helvetica', 'bold');
    doc.text(row.attendant || '-', left, y);
    doc.setFont('helvetica', 'normal');
    doc.text(currencyFormatter.format(row.total || 0), 340, y);
    y += 18;
    if (y > 760) {
      doc.addPage();
      y = 48;
    }
  });

  const blob = doc.output('blob');
  const safePeriod = sanitizeFilenamePart(periodLabel.replace(/\s+/g, ''), 'Period');
  return {
    blob,
    fileName: `CommissionSummary_${safePeriod}.pdf`,
  };
}
export default App;








