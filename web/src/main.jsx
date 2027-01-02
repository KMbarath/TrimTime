import AdminLogin from "./components/AdminLogin.jsx";
import {SharedToken} from "./components/LiveQueue.jsx";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { refreshSession, request, endSession, setWorkspaceMode as setApiWorkspaceMode } from "./api.js";
import QuickAdd from "./components/QuickAdd.jsx";
import SignIn from "./components/SignIn.jsx";
import {
  AccountWorkspace,
  AdminWorkspace,
  BarberWorkspace,
  CustomerWorkspace,
  OwnerWorkspace
} from "./components/Workspaces.jsx";
import { Feedback, FeedbackProvider } from "./components/ui.jsx";
import { CustomerLanguage, translate } from "./locale.js";
import "./styles.css";
import "./components/explore.css";

const emptyData = {
  salons: [],
  services: [],
  offers: [],
  barbers: [],
  visits: [],
  appointments: [],
  reviews: [],
  payments: [],
  notifications: [],
  savedSalons: [],
  complaints: [],
  subscriptions: [],
  serviceCategories: [],
  barber: null,
  admin: null
};

const customerNavigation = [
  { id: "explore", label: "Explore" },
  { id: "bookings", label: "Bookings" },
  { id: "saved", label: "Saved" },
  { id: "history", label: "History" },
  { id: "profile", label: "Profile" }
];

const customerPageTitles = {
  explore: "Explore",
  book: "Book an appointment",
  qr: "Scan salon QR",
  bookings: "Bookings",
  saved: "Saved salons",
  history: "Visit history",
  profile: "Profile",
  notifications: "Notifications",
  reviews: "Your reviews",
  onboarding: "Salon setup"
};
const customerBackTargets = {
  explore: "bookings",
  book: "explore",
  qr: "explore",
  bookings: "explore",
  saved: "explore",
  history: "bookings",
  profile: "explore",
  notifications: "profile",
  reviews: "profile",
  onboarding: "profile"
};

const customerPageIds = new Set([
  ...customerNavigation.map((item) => item.id),
  "book",
  "qr",
  "notifications",
  "reviews",
  "onboarding"
]);

const customerPrimaryPage = (page) => page === "book" || page === "qr" ? "explore"
  : page === "notifications" || page === "reviews" || page === "onboarding" ? "profile"
    : page;
const ownerPrimaryPage = (page) => page === "owner-setup" ? "owner-home" : ownerNavigation.some((item) => item.id === page)
  ? page
  : "owner-more";

function NavigationIcon({ id }) {
  const paths = {
    explore: <><circle cx="12" cy="12" r="9" /><path d="m15.7 8.3-2.5 5.2-5.2 2.5 2.5-5.2 5.2-2.5Z" fill="currentColor" stroke="none" /></>,
    bookings: <><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M8 3v4M16 3v4M4 10h16M8 14h3M8 17h6" /></>,
    saved: <path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" />,
    history: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2M4 5 2 7" /></>,
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.7-3.2 3.2-5 7-5s6.3 1.8 7 5" /></>,
    "owner-home": <><path d="M3.5 10.5 12 3l8.5 7.5" /><path d="M5.5 9.5V21h13V9.5M9 21v-6h6v6" /></>,
    "owner-queue": <><circle cx="9" cy="7" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 21v-2a6 6 0 0 1 12 0v2M14 15a5 5 0 0 1 7 4.6V21" /></>,
    "owner-appointments": <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M8 3v4M16 3v4M3 10h18M8 14h3M13 14h3M8 17h3" /></>,
    "owner-more": <><circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" /></>
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[id]}</svg>;
}

const ownerNavigation = [
  { id: "owner-home", label: "Dashboard" },
  { id: "owner-queue", label: "Queue" },
  { id: "owner-appointments", label: "Bookings" },
  { id: "owner-more", label: "More" }
];

const ownerPageIds = new Set([
  ...ownerNavigation.map((item) => item.id),
  "owner-setup",
  "owner-account",
  "owner-team",
  "owner-time-away",
  "owner-policy",
  "owner-alerts", "owner-branches", "owner-branch-details", "owner-help",
  "owner-photos",
  "owner-salons",
  "owner-offers",
  "owner-reports","owner-subscription",
  "owner-schedules",
  "owner-customers",
  "owner-qr"
]);

const staffNavigation = [
  { id: "owner-queue", label: "Live queue" },
  { id: "owner-appointments", label: "Appointments" },
  { id: "owner-team", label: "Team & services" },
  { id: "owner-time-away", label: "Time away" }
];

const barberNavigation = [
  { id: "barber-workboard", label: "Workboard" },
  { id: "barber-service", label: "My service" },
  { id: "barber-schedule", label: "Schedule" }
];

const adminNavigation = [
  { id: "admin-overview", label: "Overview" },
  { id: "admin-salons", label: "Salons" },
  { id: "admin-people", label: "People" },
  { id: "admin-operations", label: "Operations" },
  { id: "admin-billing", label: "Billing" },
  { id: "admin-support", label: "Support" },
  { id: "admin-communications", label: "Communications" },
  { id: "admin-settings", label: "Settings" }
];

const barberPageIds = new Set(barberNavigation.map((item) => item.id));
const adminPageIds = new Set(adminNavigation.map((item) => item.id));

function navigationFor(role) {
  if (role === "customer") return customerNavigation;
  if (role === "owner") return ownerNavigation;
  if (role === "staff") return staffNavigation;
  if (role === "barber") return barberNavigation;
  if (role === "super_admin") return adminNavigation;
  return [];
}

function roleLabel(role) {
  return {
    customer: "Customer",
    owner: "Salon owner",
    staff: "Salon staff",
    barber: "Barber",
    super_admin: "Super Admin"
  }[role] || "Account";
}

function routePageFromHash() {
  const match = String(window.location.hash || "").match(/^#\/([^/?]+)(?:\?[^#]*)?$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function qrCodeFromHash() {
  const query = String(window.location.hash || "").split("?")[1] || "";
  return new URLSearchParams(query).get("code") || "";
}

function App() {
  const [adminLogin,setAdminLogin]=useState(location.hash==="#/admin-login");
  useEffect(()=>{
    const sync=()=>setAdminLogin(location.hash==="#/admin-login");
    window.addEventListener("hashchange",sync);
    return ()=>window.removeEventListener("hashchange",sync);
  },[]);
  const [user, setUser] = useState(null);
  const [workspaceMode, setWorkspaceModeState] = useState("customer");
  const [loading, setLoading] = useState(true);
  const [coreData, setData] = useState(emptyData);
  const [offerState, setOfferState] = useState(null);
  const offerRequest = useRef(0);
  const currentOffers = offerState?.scope === user?.id + "/" + workspaceMode ? offerState : null;
  const data = React.useMemo(() => ({ ...coreData, offers: currentOffers?.items ?? [] }), [coreData, currentOffers]);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [overview, setOverview] = useState(null);
  const [quickSalon,setQuickSalon]=useState(null);
  const [quickAction,setQuickAction]=useState(null);
  const ownerContext=useRef(null);
  const closeQuick=React.useCallback(()=>setQuickSalon(null),[]);
  const [page, setPage] = useState("discover");
  const [qrLaunchCode, setQrLaunchCode] = useState("");
  const restoreScroll = useRef(0);
  const previousCustomerPage = useRef(null);
  useLayoutEffect(() => {
    window.scrollTo(0, restoreScroll.current);
    restoreScroll.current = 0;
  }, [page]);
  const [error, setError] = useState("");
  const [lastRefreshAt, setLastRefreshAt] = useState(null);
  const [customerLocale, setCustomerLocale] = useState(() => {
    try { return localStorage.getItem("trimtime.locale") === "ta" ? "ta" : "en"; }
    catch { return "en"; }
  });
  useEffect(closeQuick,[page,user?.id,workspaceMode,closeQuick]);
  const refreshPromise = useRef(null);
  const refreshAgain = useRef(false);
  const workspaceScope = useRef(null);

  useEffect(() => {
    const root = document.documentElement;
    let idleTimer;
    let customerIdleTimer;
    let previousScrollY = window.scrollY;
    const handleScroll = () => {
      const currentScrollY = window.scrollY;
      window.clearTimeout(customerIdleTimer);
      if (currentScrollY > 8) {
        root.classList.add("trimtime-customer-header-active", "trimtime-customer-scrolling");
        customerIdleTimer = window.setTimeout(() => root.classList.remove("trimtime-customer-scrolling"), 240);
      } else {
        root.classList.remove("trimtime-customer-header-active", "trimtime-customer-scrolling");
      }
      if (currentScrollY <= 8 || currentScrollY < previousScrollY) {
        root.classList.remove("trimtime-is-scrolling");
      } else if (currentScrollY > previousScrollY) {
        root.classList.add("trimtime-is-scrolling");
      }
      previousScrollY = currentScrollY;
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => root.classList.remove("trimtime-is-scrolling"), 160);
    };
    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", handleScroll, true);
      window.clearTimeout(idleTimer);
      window.clearTimeout(customerIdleTimer);
      root.classList.remove("trimtime-is-scrolling");
      root.classList.remove("trimtime-customer-header-active", "trimtime-customer-scrolling");
    };
  }, []);

  async function refreshOffers() {
    const scope = workspaceScope.current;
    const sequence = ++offerRequest.current;
    const current = () => sequence === offerRequest.current && workspaceScope.current === scope;
    try {
      const items = await request("/api/offers");
      if (current()) setOfferState({ scope, items });
    } catch (failure) {
      if (current()) setOfferState({ scope, error: failure.message || "Request failed" });
    }
  }

  async function refresh() {
    if (!user) return;
    const scope = workspaceScope.current;
    if (scope !== user.id + "/" + workspaceMode) return;
    if (refreshPromise.current) {
      refreshAgain.current = true;
      return refreshPromise.current;
    }

    const operation = (async () => {
      let connected;
      do {
        refreshAgain.current = false;
        if (["customer", "owner", "staff"].includes(user.role)) void refreshOffers();
        try {
          if (workspaceMode === "owner" && ["customer", "owner"].includes(user.role)) {
            const [salons, services, barbers, visits, appointments, payments, reviews, notifications, serviceCategories] = await Promise.all([
              request("/api/me/salons"),
              request("/api/services"),
              request("/api/barbers"),
              request("/api/visits"),
              request("/api/appointments"),
              request("/api/payments"),
              request("/api/reviews"),
              request("/api/notifications"),
              request("/api/service-categories"),
            ]);
            if (scope !== workspaceScope.current) return;
            setData({ ...emptyData, salons, ownerSalons: salons, services, barbers, visits, appointments, payments, reviews, notifications, serviceCategories });
          } else if (["customer", "owner"].includes(user.role)) {
            const [salons, services, barbers, visits, appointments, reviews, payments, notifications, savedSalons, complaints, ownerSalons] = await Promise.all([
              request("/api/salons"),
              request("/api/services"),
              request("/api/barbers"),
              request("/api/visits"),
              request("/api/appointments"),
              request("/api/reviews"),
              request("/api/payments"),
              request("/api/notifications"),
              request("/api/me/saved-salons"),
              request("/api/complaints"),
              request("/api/me/salons"),
            ]);
            if (scope !== workspaceScope.current) return;
            setData({ ...emptyData, salons, services, barbers, visits, appointments, reviews, payments, notifications, savedSalons, complaints, ownerSalons });
          } else if (user.role === "owner" || user.role === "staff") {
            const [salons, services, barbers, visits, appointments, payments, reviews, subscriptions, serviceCategories] = await Promise.all([
              request("/api/me/salons"),
              request("/api/services"),
              request("/api/barbers"),
              request("/api/visits"),
              request("/api/appointments"),
              request("/api/payments"),
              request("/api/reviews"),
              request("/api/subscriptions"),
              request("/api/service-categories"),
            ]);
            if (scope !== workspaceScope.current) return;
            setData({ ...emptyData, salons, services, barbers, visits, appointments, payments, reviews, subscriptions, serviceCategories });
          } else if (user.role === "barber") {
            const [salons, services, barbers, visits, appointments, payments, barber, serviceCategories] = await Promise.all([
              request("/api/me/salons"),
              request("/api/services"),
              request("/api/barbers"),
              request("/api/visits"),
              request("/api/appointments"),
              request("/api/payments"),
              request("/api/me/barber"),
              request("/api/service-categories"),
            ]);
            if (scope !== workspaceScope.current) return;
            setData({ ...emptyData, salons, services, barbers, visits, appointments, payments, barber, serviceCategories });
          } else if (user.role === "super_admin") {
            const admin = await request("/api/admin/workspace");
            if (scope !== workspaceScope.current) return;
            setOverview(admin.overview);
            setData({ ...emptyData, admin });
          }
          connected=true;
          setLastRefreshAt(Date.now());
          setError("");
        } catch (requestError) {
          connected=false;
          if (workspaceScope.current === scope) setError(requestError.message);
        } finally {
          if (workspaceScope.current === scope) setDataLoaded(true);
        }
      } while (refreshAgain.current);
      return connected;
    })();

    refreshPromise.current = operation;
    try {
      return await operation;
    } finally {
      if (refreshPromise.current === operation) refreshPromise.current = null;
    }
  }

  const [restoreError, setRestoreError] = useState("");
  const [restoreAttempt, setRestoreAttempt] = useState(0);

  useEffect(() => {
    function signedOut() {
      setUser(null);
      setError("");
      setRestoreError("");
      setLoading(false);
      window.dispatchEvent(new Event("trimtime:page-changed"));
      const admin = adminPageIds.has(routePageFromHash()) || location.hash==="#/admin-login";
      setAdminLogin(admin);
      const destination = admin ? "admin-login" : "signin";
      setPage(destination);
      window.history.replaceState({ trimtimeSignedOut: true }, "", `${window.location.pathname}#/${destination}`);
    }
    function resume(event) {
      // A page restored from the back/forward cache may predate a sign-out in another tab.
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("trimtime:signed-out", signedOut);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("trimtime:signed-out", signedOut);
      window.removeEventListener("pageshow", resume);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setRestoreError("");
    refreshSession()
      .then(session => {
        if (active) setUser(session.user);
      })
      .catch(error => {
        if (active && error.status !== 401) {
          setRestoreError("We couldn’t reconnect to BYS. Please try again.");
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [restoreAttempt]);

  useEffect(() => {
    if (!restoreError) return;
    const retry = () => setRestoreAttempt(value => value + 1);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [restoreError]);

  useEffect(() => {
    if (!user) return undefined;
    const syncQrRoute = () => {
      if (["customer", "owner"].includes(user.role) && workspaceMode === "customer"
          && routePageFromHash() === "qr") {
        window.dispatchEvent(new Event("trimtime:page-changed"));
        setPage("qr");
        setQrLaunchCode(qrCodeFromHash());
      }
    };
    window.addEventListener("hashchange", syncQrRoute);
    return () => window.removeEventListener("hashchange", syncQrRoute);
  }, [user, workspaceMode]);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    const handlePopState = (event) => {
      restoreScroll.current = event.state?.scrollY || 0;
      const nextPage = event.state?.trimtimePage || routePageFromHash();
      if (typeof nextPage === "string") {
        window.dispatchEvent(new Event("trimtime:page-changed"));
        setPage(nextPage);
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.history.scrollRestoration = previous;
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setWorkspaceModeState("customer");
      setApiWorkspaceMode("customer");
      return;
    }
    let savedMode = user.role==="owner"?"owner":"customer";
    try {
      const saved=localStorage.getItem(`trimtime.workspace-mode.${user.id}`);
      if(saved==="owner"||saved==="customer")savedMode=saved;
    } catch {}
    workspaceScope.current = user.id + "/" + savedMode;
    setWorkspaceModeState(savedMode);
    setApiWorkspaceMode(savedMode);
  }, [user?.id]);

  useEffect(() => {
    if (!user) {
      workspaceScope.current = null;
      refreshPromise.current = null;
      setOfferState(null);
      setData(emptyData);
      setOverview(null);
      setDataLoaded(false);
      return;
    }
    if (workspaceScope.current !== user.id + "/" + workspaceMode) return;
    refreshPromise.current = null;
    const activeRole = ["customer", "owner"].includes(user.role)
      ? workspaceMode === "owner" ? "owner" : "customer"
      : user.role;
    const navigation = navigationFor(activeRole);
    const routePage = routePageFromHash();
    if (activeRole === "customer" && routePage === "qr") {
      const code = qrCodeFromHash();
      if (code) setQrLaunchCode(code);
    } else {
      setQrLaunchCode("");
    }
    const allowedPages = activeRole === "customer" ? customerPageIds
      : activeRole === "owner" ? ownerPageIds
        : activeRole === "barber" ? barberPageIds
          : activeRole === "super_admin" ? adminPageIds
            : new Set(navigation.map((item) => item.id));
    const nextPage = routePage && allowedPages.has(routePage) ? routePage : navigation[0]?.id || "account";
    setPage(nextPage);
    window.history.replaceState({ ...window.history.state, trimtimePage: nextPage }, "", `#/${encodeURIComponent(nextPage)}`);
    setDataLoaded(false);
    void refresh();
  }, [user, workspaceMode]);

  useEffect(() => {
    const shouldPoll = user?.role === "customer" && page === "bookings"
      || workspaceMode === "owner" && ["owner-home","owner-queue","owner-appointments"].includes(page)
      || user?.role === "barber" && page === "barber-queue";
    if (!shouldPoll) return undefined;
    let delay=15000, timer, stopped=false, running=false;
    async function poll(){
      clearTimeout(timer);
      if(stopped||running||document.hidden||!navigator.onLine)return;
      running=true;
      const connected=await refresh();
      running=false;
      delay=connected?15000:Math.min(60000,delay*2);
      if(!stopped)timer=setTimeout(poll,delay);
    }
    timer=setTimeout(poll,delay);
    document.addEventListener("visibilitychange",poll);
    window.addEventListener("online",poll);
    return ()=>{
      stopped=true;clearTimeout(timer);
      document.removeEventListener("visibilitychange",poll);
      window.removeEventListener("online",poll);
    };
  }, [page, user, workspaceMode]);

  useEffect(() => {
    const updateLocale = (event) => {
      const locale = event.detail === "ta" ? "ta" : "en";
      setCustomerLocale(locale);
      document.documentElement.lang = locale;
    };
    window.addEventListener("trimtime:locale-changed", updateLocale);
    document.documentElement.lang = customerLocale;
    return () => window.removeEventListener("trimtime:locale-changed", updateLocale);
  }, [customerLocale]);

  async function signOut() {
    setError("");
    try {
      await request("/api/auth/logout", { method: "POST" });
      endSession();
    } catch (logoutError) {
      setError(`Could not end the server session: ${logoutError.message}`);
    }
  }

  function signedIn(nextUser, signInError = "") {
    setError(signInError);
    const navigation = navigationFor(nextUser.role);
    const qrLaunchRequested = nextUser.role === "customer" && routePageFromHash() === "qr";
    const qrCode = qrLaunchRequested ? qrCodeFromHash() : "";
    setQrLaunchCode(qrCode);
    const nextPage = qrLaunchRequested ? "qr" : navigation[0]?.id || "account";
    window.history.replaceState({ trimtimePage: nextPage }, "", `#/${encodeURIComponent(nextPage)}`);
    window.dispatchEvent(new Event("trimtime:page-changed"));
    setPage(nextPage);
    setUser(nextUser);
  }

  function navigatePage(nextPage, { recordPrevious = true } = {}) {
    if (!nextPage) return;
    if (routePageFromHash() === nextPage) {
      setPage(nextPage);
      return;
    }
    if (recordPrevious && user
        && (user.role === "customer" || (user.role === "owner" && workspaceMode === "customer"))
        && customerPageIds.has(page) && customerPageIds.has(nextPage) && page !== nextPage) {
      previousCustomerPage.current = page;
    }
    restoreScroll.current = 0;
    window.history.replaceState({ ...window.history.state, scrollY: window.scrollY }, "");
    window.history.pushState({ trimtimePage: nextPage }, "", `#/${encodeURIComponent(nextPage)}`);
    window.dispatchEvent(new Event("trimtime:page-changed"));
    setPage(nextPage);
  }

  const ownerSalons = (data.ownerSalons || []).filter(salon => salon.membershipRole === "owner");
  const hasOwnerAccess = ["customer", "owner"].includes(user?.role)
    && (user.role === "owner" || ownerSalons.length > 0);
  const activeRole = ["customer", "owner"].includes(user?.role)
    ? workspaceMode === "owner" && hasOwnerAccess ? "owner" : "customer"
    : user?.role;

  function switchWorkspace(mode) {
    if (!["customer", "owner"].includes(mode) || (mode === "owner" && !hasOwnerAccess)) return;
    workspaceScope.current = user.id + "/" + mode;
    setApiWorkspaceMode(mode);
    setWorkspaceModeState(mode);
    try { localStorage.setItem(`trimtime.workspace-mode.${user.id}`, mode); } catch {}
    navigatePage(mode === "owner" ? ownerNavigation[0].id : customerNavigation[0].id);
  }

  function enterOwnerWorkspaceAfterCreation(destination, ownerSalons) {
    setData(current => ({ ...current, ownerSalons }));
    workspaceScope.current = user.id + "/owner";
    setApiWorkspaceMode("owner");
    setWorkspaceModeState("owner");
    try { localStorage.setItem(`trimtime.workspace-mode.${user.id}`, "owner"); } catch {}
    navigatePage(["owner-team", "owner-setup"].includes(destination) ? destination : ownerNavigation[0].id);
  }

  if (loading) {
    return (
      <main className="loading-screen" role="status" aria-live="polite">
        <div className="splash-lockup">
          <strong>BYS</strong>
        </div>
      </main>
    );
  }

  if (restoreError && !user) {
    return <main className="loading-screen">
      <div className="splash-lockup">
        <strong>BYS</strong>
      </div>
      <Feedback error={restoreError} />
      <button type="button" className="button" onClick={() => setRestoreAttempt(value => value + 1)}>Try again</button>
    </main>;
  }

  if (!user) {
    if(adminLogin)return <AdminLogin onSignedIn={signedIn}/>;
    return <div className="app-shell signed-out"><Feedback error={error} /><SignIn onSignedIn={signedIn} /></div>;
  }

  const navigation = navigationFor(activeRole);
  const currentPage = activeRole === "customer"
    ? customerPageIds.has(page) ? page : customerNavigation[0].id
    : activeRole === "owner"
      ? ownerPageIds.has(page) ? page : ownerNavigation[0].id
      : activeRole === "barber"
        ? barberPageIds.has(page) ? page : barberNavigation[0].id
        : activeRole === "super_admin"
          ? adminPageIds.has(page) ? page : adminNavigation[0].id
          : navigation.some((item) => item.id === page) ? page : navigation[0]?.id;
  const activeNavigationPage = activeRole === "customer"
    ? customerPrimaryPage(currentPage)
    : activeRole === "owner" ? ownerPrimaryPage(currentPage) : currentPage;
  const customerHeaderTitle = translate(customerLocale, customerPageTitles[currentPage] || "Explore");
  function goBackFromCustomerPage() {
    const previousPage = previousCustomerPage.current;
    previousCustomerPage.current = null;
    const targetPage = previousPage && previousPage !== currentPage
      ? previousPage
      : customerBackTargets[currentPage] || "explore";
    navigatePage(targetPage, { recordPrevious: false });
  }
  const initial = (user.displayName || user.name || "B").trim().slice(0, 1).toUpperCase();
  let workspace;
  const workspaceUser = { ...user, role: activeRole };

  if (activeRole === "customer") {
    workspace = <CustomerWorkspace onMobileVerified={phone => setUser(current => current?.id === user.id ? { ...current, phone } : current)} page={currentPage} data={data} user={workspaceUser} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} syncError={error} lastRefreshAt={lastRefreshAt} qrLaunchCode={qrLaunchCode} setQrLaunchCode={setQrLaunchCode} hasOwnerAccess={hasOwnerAccess} onSwitchWorkspace={switchWorkspace} onSalonCreated={enterOwnerWorkspaceAfterCreation} />;
  } else if (activeRole === "owner" || activeRole === "staff") {
    workspace = <OwnerWorkspace ownerContext={ownerContext} quickAction={quickAction} clearQuickAction={setQuickAction} page={currentPage} data={activeRole === "owner" ? { ...data, salons: ownerSalons } : data} user={workspaceUser} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} onSwitchWorkspace={switchWorkspace} />;
  } else if (activeRole === "barber") {
    workspace = <BarberWorkspace page={currentPage} data={data} user={workspaceUser} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} />;
  } else if (activeRole === "super_admin") {
    workspace = <AdminWorkspace page={currentPage} overview={overview} data={data.admin} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} />;
  } else {
    workspace = <section className="workspace"><h1>Role not supported</h1><p>Contact your administrator to review this account.</p></section>;
  }

  return (
    <CustomerLanguage.Provider value={customerLocale}>
    <div className={`app-shell${activeRole === "customer" ? " customer-client-shell" : ""}${activeRole === "customer" && ["explore", "book", "qr"].includes(currentPage) ? " customer-explore-shell" : ""}${activeRole === "customer" && currentPage === "book" ? " customer-booking-shell" : ""}${activeRole === "customer" && currentPage === "bookings" ? " customer-bookings-shell" : ""}${activeRole === "customer" && currentPage === "saved" ? " customer-saved-shell" : ""}${activeRole === "customer" && currentPage === "history" ? " customer-history-shell" : ""}${activeRole === "customer" && currentPage === "profile" ? " customer-profile-shell" : ""}${activeRole === "customer" && currentPage === "onboarding" ? " customer-onboarding-shell" : ""}${["owner","staff"].includes(activeRole) ? " owner-shell" : ""}`}>
      <aside className="sidebar">
        <button className="brand-lockup brand-button" onClick={() => navigatePage(navigation[0]?.id || "profile")} aria-label="BYS home">
          <span className="brand-mark">✂</span><span>BYS</span>
        </button>
        <div className="sidebar-section-label">Workspace</div>
        <nav className="side-nav" aria-label="Main navigation">
          {navigation.map((item, index) => (
            <button
              className={`side-link ${activeNavigationPage === item.id ? "active" : ""}`}
              key={item.id}
              onClick={() => navigatePage(item.id)}
              aria-current={activeNavigationPage === item.id ? "page" : undefined}
            >
              <span className="nav-index">{activeRole === "customer" ? <NavigationIcon id={item.id} /> : String(index + 1).padStart(2, "0")}</span>
              <span>{activeRole === "customer" ? translate(customerLocale, item.label) : ["owner-setup", "owner-home", "owner-queue", "owner-appointments","owner-team","owner-schedules","owner-photos","owner-salons","owner-qr","owner-reports","owner-subscription","owner-more","owner-alerts","owner-branches","owner-branch-details","owner-help"].includes(currentPage) && item.id === "owner-home" ? "Home" : item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip"><span className="avatar">{initial}</span><span><strong>{roleLabel(activeRole)}</strong><small>{user.phone || "Signed in"}</small></span></div>
        </div>
      </aside>
      <div className="main-column">
        {activeRole === "customer" && !["explore","onboarding"].includes(currentPage) && (
          <header className="customer-floating-header" aria-label="Customer page navigation">
            <button type="button" className="customer-floating-back" onClick={goBackFromCustomerPage} aria-label={`Back from ${customerHeaderTitle}`}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 12H5m7 7-7-7 7-7" />
              </svg>
            </button>
            <h1>{customerHeaderTitle}</h1>
            <span className="customer-floating-mark" aria-hidden="true">✂</span>
          </header>
        )}
        <Feedback error={error} onDismiss={() => setError("")} />
        <main className="main-content" inert={quickSalon?true:undefined}>
          {currentOffers?.error && (
            <div className="inline-error" role="alert">
              Offers unavailable. {currentOffers.error}{" "}
              <button type="button" className="secondary" onClick={refreshOffers}>Retry offers</button>
            </div>
          )}
          {workspace}
        </main>
        {activeRole==="owner"&&quickSalon&&<QuickAdd salon={quickSalon} onClose={closeQuick} onChoose={action=>{
          closeQuick();setQuickAction(action);navigatePage(action.page);
        }}/>}
        <nav className={`mobile-nav ${activeRole==="owner"?"owner-quick-nav":""} ${activeRole === "customer" ? "customer-bottom-nav" : ""}`} aria-label="Mobile navigation">
          {navigation.map((item, index) => <React.Fragment key={item.id}>
            {activeRole==="owner"&&index===2&&<button type="button" className="quick-trigger" aria-expanded={!!quickSalon} aria-controls="quick-add" aria-haspopup="dialog"
              disabled={!ownerSalons.length} onClick={()=>setQuickSalon(quickSalon?null:ownerContext.current)}>
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 12h18M12 3v18"/></svg></span>Add
            </button>}
            <button
              className={activeNavigationPage === item.id ? "active" : ""}
              key={item.id}
              onClick={() => {
                closeQuick();
                if (activeRole === "customer" && item.id === "explore") {
                  window.dispatchEvent(new Event("trimtime:explore-home"));
                }
                navigatePage(item.id);
              }}
              aria-current={activeNavigationPage === item.id ? "page" : undefined}
            >
              <span>{["customer", "owner", "staff"].includes(activeRole) ? <NavigationIcon id={item.id} /> : String(index + 1).padStart(2, "0")}</span>{activeRole === "customer" ? translate(customerLocale, item.label) : ["owner-setup", "owner-home", "owner-queue", "owner-appointments","owner-team","owner-schedules","owner-photos","owner-salons","owner-qr","owner-reports","owner-subscription","owner-more","owner-alerts","owner-branches","owner-branch-details","owner-help"].includes(currentPage) && item.id === "owner-home" ? "Home" : item.label}
            </button>
          </React.Fragment>)}
        </nav>
      </div>
    </div>
    </CustomerLanguage.Provider>
  );
}

createRoot(document.getElementById("root")).render(
  <FeedbackProvider>
    {location.hash.startsWith("#/track-token/")?<SharedToken />:<App />}
  </FeedbackProvider>
);
