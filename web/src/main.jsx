import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { refreshSession, request, endSession } from "./api.js";
import SignIn from "./components/SignIn.jsx";
import {
  AccountWorkspace,
  AdminWorkspace,
  BarberWorkspace,
  CustomerWorkspace,
  OwnerWorkspace
} from "./components/Workspaces.jsx";
import { Feedback } from "./components/ui.jsx";
import { CustomerLanguage, translate } from "./locale.js";
import "./styles.css";

const emptyData = {
  salons: [],
  services: [],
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
const ownerPrimaryPage = (page) => ownerNavigation.some((item) => item.id === page)
  ? page
  : "owner-more";

function NavigationIcon({ id }) {
  const paths = {
    explore: <><circle cx="12" cy="12" r="9" /><path d="m15.7 8.3-2.5 5.2-5.2 2.5 2.5-5.2 5.2-2.5Z" fill="currentColor" stroke="none" /></>,
    bookings: <><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M8 3v4M16 3v4M4 10h16M8 14h3M8 17h6" /></>,
    saved: <path d="M20.8 8.6c0 5.3-9.8 11-9.8 11S1.2 13.9 1.2 8.6A4.6 4.6 0 0 1 10 6.4a4.6 4.6 0 0 1 10.8 2.2Z" />,
    history: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2M4 5 2 7" /></>,
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.7-3.2 3.2-5 7-5s6.3 1.8 7 5" /></>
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
  "owner-account",
  "owner-team",
  "owner-time-away",
  "owner-policy",
  "owner-salons",
  "owner-reports",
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
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(emptyData);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [overview, setOverview] = useState(null);
  const [page, setPage] = useState("discover");
  const [qrLaunchCode, setQrLaunchCode] = useState("");
  const restoreScroll = useRef(0);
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
  const refreshPromise = useRef(null);
  const refreshAgain = useRef(false);

  async function refresh() {
    if (!user) return;
    if (refreshPromise.current) {
      refreshAgain.current = true;
      return refreshPromise.current;
    }

    const operation = (async () => {
      do {
        refreshAgain.current = false;
        try {
          if (user.role === "customer") {
            const [salons, services, barbers, visits, appointments, reviews, payments, notifications, savedSalons, complaints] = await Promise.all([
              request("/api/salons"),
              request("/api/services"),
              request("/api/barbers"),
              request("/api/visits"),
              request("/api/appointments"),
              request("/api/reviews"),
              request("/api/payments"),
              request("/api/notifications"),
              request("/api/me/saved-salons"),
              request("/api/complaints")
            ]);
            setData({ salons, services, barbers, visits, appointments, reviews, payments, notifications, savedSalons, complaints });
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
            setData({ ...emptyData, salons, services, barbers, visits, appointments, payments, barber, serviceCategories });
          } else if (user.role === "super_admin") {
            const admin = await request("/api/admin/workspace");
            setOverview(admin.overview);
            setData({ ...emptyData, admin });
          }
          setLastRefreshAt(Date.now());
          setError("");
        } catch (requestError) {
          setError(requestError.message);
        } finally {
          setDataLoaded(true);
        }
      } while (refreshAgain.current);
    })();

    refreshPromise.current = operation;
    try {
      await operation;
    } finally {
      refreshPromise.current = null;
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
      setPage("signin");
      window.history.replaceState({ trimtimeSignedOut: true }, "", `${window.location.pathname}#/signin`);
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
          setRestoreError("We couldn’t reconnect to TrimTime. Please try again.");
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
      if (user.role === "customer" && routePageFromHash() === "qr") {
        setPage("qr");
        setQrLaunchCode(qrCodeFromHash());
      }
    };
    window.addEventListener("hashchange", syncQrRoute);
    return () => window.removeEventListener("hashchange", syncQrRoute);
  }, [user]);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    const handlePopState = (event) => {
      restoreScroll.current = event.state?.scrollY || 0;
      const nextPage = event.state?.trimtimePage || routePageFromHash();
      if (typeof nextPage === "string") setPage(nextPage);
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.history.scrollRestoration = previous;
      window.removeEventListener("popstate", handlePopState);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setData(emptyData);
      setOverview(null);
      setDataLoaded(false);
      return;
    }
    const navigation = navigationFor(user.role);
    const routePage = routePageFromHash();
    if (user.role === "customer" && routePage === "qr") {
      const code = qrCodeFromHash();
      if (code) setQrLaunchCode(code);
    } else {
      setQrLaunchCode("");
    }
    const nextPage = routePage || navigation[0]?.id || "account";
    setPage(nextPage);
    window.history.replaceState({ ...window.history.state, trimtimePage: nextPage }, "", `#/${encodeURIComponent(nextPage)}`);
    setDataLoaded(false);
    void refresh();
  }, [user]);

  useEffect(() => {
    const shouldPoll = user?.role === "customer" && page === "bookings"
      || user?.role === "barber" && page === "barber-queue";
    if (!shouldPoll) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [page, user]);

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
    setPage(nextPage);
    setUser(nextUser);
  }

  function navigatePage(nextPage) {
    if (!nextPage) return;
    if (routePageFromHash() === nextPage) {
      setPage(nextPage);
      return;
    }
    restoreScroll.current = 0;
    window.history.replaceState({ ...window.history.state, scrollY: window.scrollY }, "");
    window.history.pushState({ trimtimePage: nextPage }, "", `#/${encodeURIComponent(nextPage)}`);
    setPage(nextPage);
  }

  if (loading) {
    return (
      <main className="loading-screen" role="status" aria-live="polite">
        <div className="splash-lockup">
          <strong>Trim<span>Time</span></strong>
        </div>
      </main>
    );
  }

  if (restoreError && !user) {
    return <main className="loading-screen">
      <div className="splash-lockup">
        <strong>Trim<span>Time</span></strong>
      </div>
      <p role="alert">{restoreError}</p>
      <button type="button" className="button" onClick={() => setRestoreAttempt(value => value + 1)}>Try again</button>
    </main>;
  }

  if (!user) {
    return <div className="app-shell signed-out"><Feedback error={error} /><SignIn onSignedIn={signedIn} /></div>;
  }

  const navigation = navigationFor(user.role);
  const currentPage = user.role === "customer"
    ? customerPageIds.has(page) ? page : customerNavigation[0].id
    : user.role === "owner"
      ? ownerPageIds.has(page) ? page : ownerNavigation[0].id
      : user.role === "barber"
        ? barberPageIds.has(page) ? page : barberNavigation[0].id
        : user.role === "super_admin"
          ? adminPageIds.has(page) ? page : adminNavigation[0].id
          : navigation.some((item) => item.id === page) ? page : navigation[0]?.id;
  const activeNavigationPage = user.role === "customer"
    ? customerPrimaryPage(currentPage)
    : user.role === "owner" ? ownerPrimaryPage(currentPage) : currentPage;
  const initial = (user.displayName || user.name || "T").trim().slice(0, 1).toUpperCase();
  let workspace;

  if (user.role === "customer") {
    workspace = <CustomerWorkspace onMobileVerified={phone => setUser(current => current?.id === user.id ? { ...current, phone } : current)} page={currentPage} data={data} user={user} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} syncError={error} lastRefreshAt={lastRefreshAt} qrLaunchCode={qrLaunchCode} setQrLaunchCode={setQrLaunchCode} />;
  } else if (user.role === "owner" || user.role === "staff") {
    workspace = <OwnerWorkspace page={currentPage} data={data} user={user} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} />;
  } else if (user.role === "barber") {
    workspace = <BarberWorkspace page={currentPage} data={data} user={user} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} />;
  } else if (user.role === "super_admin") {
    workspace = <AdminWorkspace page={currentPage} overview={overview} data={data.admin} refresh={refresh} setPage={navigatePage} signOut={signOut} dataLoading={!dataLoaded} />;
  } else {
    workspace = <section className="workspace"><h1>Role not supported</h1><p>Contact your administrator to review this account.</p></section>;
  }

  return (
    <CustomerLanguage.Provider value={customerLocale}>
    <div className={`app-shell${user.role === "customer" && ["explore", "book", "qr"].includes(currentPage) ? " customer-explore-shell" : ""}${user.role === "customer" && currentPage === "book" ? " customer-booking-shell" : ""}${user.role === "customer" && currentPage === "bookings" ? " customer-bookings-shell" : ""}${user.role === "customer" && currentPage === "saved" ? " customer-saved-shell" : ""}${user.role === "customer" && currentPage === "history" ? " customer-history-shell" : ""}${user.role === "customer" && currentPage === "profile" ? " customer-profile-shell" : ""}${user.role === "customer" && currentPage === "onboarding" ? " customer-onboarding-shell" : ""}${["owner","staff"].includes(user.role) ? " owner-shell" : ""}`}>
      <aside className="sidebar">
        <button className="brand-lockup brand-button" onClick={() => navigatePage(navigation[0]?.id || "profile")} aria-label="TrimTime home">
          <span className="brand-mark">T</span><span>TrimTime</span>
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
              <span className="nav-index">{user.role === "customer" ? <NavigationIcon id={item.id} /> : String(index + 1).padStart(2, "0")}</span>
              <span>{user.role === "customer" ? translate(customerLocale, item.label) : item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip"><span className="avatar">{initial}</span><span><strong>{roleLabel(user.role)}</strong><small>{user.phone || "Signed in"}</small></span></div>
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <div className="mobile-brand"><span className="brand-mark">T</span><strong>TrimTime</strong></div>
          <div className="topbar-context"><span className="status-dot" /> Connected workspace</div>
          <div className="topbar-actions"><span>{roleLabel(user.role)}</span></div>
        </header>
        {error && <div className="global-error" role="alert"><Feedback error={error} /><button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
        <main className="main-content">
          {workspace}
        </main>
        <nav className={`mobile-nav ${user.role === "customer" ? "customer-bottom-nav" : ""}`} aria-label="Mobile navigation">
          {navigation.map((item, index) => (
            <button
              className={activeNavigationPage === item.id ? "active" : ""}
              key={item.id}
              onClick={() => navigatePage(item.id)}
              aria-current={activeNavigationPage === item.id ? "page" : undefined}
            >
              <span>{user.role === "customer" ? <NavigationIcon id={item.id} /> : String(index + 1).padStart(2, "0")}</span>{user.role === "customer" ? translate(customerLocale, item.label) : item.label}
            </button>
          ))}
        </nav>
      </div>
    </div>
    </CustomerLanguage.Provider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
