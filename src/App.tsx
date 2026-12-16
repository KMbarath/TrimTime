import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  getCountries,
  getCountryCallingCode,
  getExampleNumber,
  parsePhoneNumberFromString,
  validatePhoneNumberLength,
  type CountryCode,
} from "libphonenumber-js/mobile";
import mobileExamples from "libphonenumber-js/examples.mobile.json";
import phoneMetadata from "libphonenumber-js/metadata.mobile.json";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Compass,
  Crown,
  Heart,
  Home,
  MapPin,
  Menu,
  MessageCircle,
  Plus,
  Phone,
  Search,
  Scissors,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  Upload,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import {
  ApiError,
  apiRequest,
  clearSession,
  getStoredUser,
  getAssetUrl,
  restoreSession,
  storeSession,
  type AvailabilitySlot,
  type Booking,
  type CustomerSession,
  type OwnerSalon,
  type Salon,
  type SalonBranch,
  type SalonService,
} from "./api";

type Screen = "landing" | "account-type" | "home" | "salon" | "service" | "barber" | "time" | "review" | "confirmed" | "bookings" | "profile" | "auth" | "owner";
type IconType = typeof Home;

function dateKey(date: Date, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find(({ type }) => type === "year")?.value;
  const month = parts.find(({ type }) => type === "month")?.value;
  const day = parts.find(({ type }) => type === "day")?.value;
  return `${year}-${month}-${day}`;
}

function formatBookingDate(value: string, options: Intl.DateTimeFormatOptions, timezone?: string) {
  return new Intl.DateTimeFormat("en-US", { ...options, ...(timezone ? { timeZone: timezone } : {}) })
    .format(new Date(`${value}T12:00:00Z`));
}

function localTimeLabel(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" })
    .format(new Date(value));
}

type TimePreference = "any" | "early-morning" | "morning" | "afternoon" | "evening" | "custom";

const timePreferenceRanges: Partial<Record<TimePreference, { start: string; end: string }>> = {
  "early-morning": { start: "06:00", end: "09:00" },
  morning: { start: "09:00", end: "12:00" },
  afternoon: { start: "12:00", end: "17:00" },
  evening: { start: "17:00", end: "23:00" },
};

function getPreferredTimeRange(preference: TimePreference, customStart: string, customEnd: string) {
  if (preference === "any") return null;
  if (preference === "custom") {
    return customStart && customEnd && customStart < customEnd
      ? { start: customStart, end: customEnd }
      : null;
  }
  return timePreferenceRanges[preference] ?? null;
}

function addDays(date: string, amount: number) {
  const result = new Date(`${date}T12:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + amount);
  return result.toISOString().slice(0, 10);
}

function openingTimeLabel(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  const period = hours! >= 12 ? "PM" : "AM";
  return `${hours! % 12 || 12}:${String(minutes).padStart(2, "0")} ${period}`;
}

const weekDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const countryDisplayNames = new Intl.DisplayNames(["en"], { type: "region" });
const phoneCountries = getCountries()
  .map((country) => {
    const callingCode = getCountryCallingCode(country);
    const exampleLength = getExampleNumber(country, mobileExamples)?.nationalNumber.length;
    const typePlans = phoneMetadata.countries[country]?.[11];
    const mobilePlan = Array.isArray(typePlans) ? typePlans[1] : undefined;
    const metadataLengths = Array.isArray(mobilePlan) ? mobilePlan[1] : undefined;
    const possibleLengths = Array.isArray(metadataLengths)
      ? metadataLengths.filter((length): length is number => typeof length === "number" && Number.isInteger(length) && length > 0)
      : [];
    const fallbackLength = exampleLength ?? Math.max(1, 15 - callingCode.length);
    const numberLengths = possibleLengths.length
      ? possibleLengths.sort((left, right) => left - right)
      : [fallbackLength];
    return {
      country,
      name: countryDisplayNames.of(country) ?? country,
      callingCode,
      exampleLength: exampleLength ?? fallbackLength,
      numberLengths,
      maxNumberLength: Math.max(...numberLengths),
    };
  })
  .sort((left, right) => left.name.localeCompare(right.name));

function getDefaultPhoneCountry(): CountryCode {
  const region = navigator.language.match(/-([a-z]{2})(?:-|$)/i)?.[1]?.toUpperCase();
  return phoneCountries.find(({ country }) => country === region)?.country ?? "IN";
}

function DigitBoxes({
  label,
  value,
  onChange,
  expectedLength,
  maxLength,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  expectedLength: number;
  maxLength: number;
  autoComplete?: string;
}) {
  const visibleLength = Math.min(maxLength, Math.max(expectedLength, value.length));
  const focusCell = (index: number) => {
    const inputs = document.querySelectorAll<HTMLInputElement>(`[data-digit-group="${label}"] input`);
    inputs[index]?.focus();
  };
  const applyDigits = (index: number, entered: string) => {
    const digits = entered.replace(/\D/g, "").slice(0, maxLength - index);
    if (!digits) return;
    const next = value.split("");
    for (let offset = 0; offset < digits.length; offset += 1) next[index + offset] = digits[offset]!;
    onChange(next.join("").slice(0, maxLength));
    focusCell(Math.min(index + digits.length, visibleLength - 1));
  };

  return (
    <div
      className="digit-boxes"
      role="group"
      aria-label={label}
      data-digit-group={label}
      style={{ gridTemplateColumns: `repeat(${visibleLength}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: visibleLength }, (_, index) => (
        <input
          key={index}
          aria-label={`${label}, digit ${index + 1}`}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? autoComplete : "off"}
          value={value[index] ?? ""}
          maxLength={maxLength}
          onChange={(event) => {
            const entered = event.currentTarget.value;
            if (!entered.replace(/\D/g, "")) {
              const next = value.split("");
              next[index] = "";
              onChange(next.join(""));
              return;
            }
            applyDigits(index, entered);
          }}
          onPaste={(event) => {
            event.preventDefault();
            applyDigits(index, event.clipboardData.getData("text"));
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              focusCell(index - 1);
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              focusCell(index + 1);
            } else if (event.key === "Backspace" && !value[index] && index > 0) {
              event.preventDefault();
              const next = value.split("");
              next[index - 1] = "";
              onChange(next.join(""));
              focusCell(index - 1);
            }
          }}
        />
      ))}
    </div>
  );
}

const serviceIcons = [Scissors, Sparkles, DropletIcon, Crown];
const categories: { title: string; icon: IconType }[] = [
  { title: "Hair cut", icon: Scissors },
  { title: "Beard", icon: Sparkles },
  { title: "Colour", icon: Crown },
  { title: "Spa", icon: Heart },
];

function DropletIcon({ size = 22 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 22a7 7 0 0 0 7-7c0-4-7-13-7-13S5 11 5 15a7 7 0 0 0 7 7Z" /><path d="M8.5 15a3.5 3.5 0 0 0 3.5 3.5" /></svg>;
}

function App() {
  const [screen, setScreen] = useState<Screen>(() => {
    const user = getStoredUser();
    return user?.role === "owner" ? "owner" : user?.role === "customer" ? "home" : "landing";
  });
  const [previousScreen, setPreviousScreen] = useState<Screen>("home");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [salons, setSalons] = useState<Salon[]>([]);
  const [salonsLoading, setSalonsLoading] = useState(true);
  const [salonsError, setSalonsError] = useState("");
  const [salonRefresh, setSalonRefresh] = useState(0);
  const [location, setLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState("");
  const [selectedSalon, setSelectedSalon] = useState<Salon | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [serviceOptions, setServiceOptions] = useState<SalonService[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState("");
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [selectedBarber, setSelectedBarber] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<AvailabilitySlot | null>(null);
  const [selectedDate, setSelectedDate] = useState(() => dateKey(new Date()));
  const [timePreference, setTimePreference] = useState<TimePreference>("any");
  const [customStartTime, setCustomStartTime] = useState("09:00");
  const [customEndTime, setCustomEndTime] = useState("12:00");
  const [availabilitySlots, setAvailabilitySlots] = useState<AvailabilitySlot[]>([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [availabilityLoaded, setAvailabilityLoaded] = useState(false);
  const [availabilityRefresh, setAvailabilityRefresh] = useState(0);
  const [sessionUser, setSessionUser] = useState<CustomerSession["user"] | null>(() => getStoredUser());
  const [sessionReady, setSessionReady] = useState(() => !getStoredUser());
  const [sessionError, setSessionError] = useState("");
  const [sessionRetry, setSessionRetry] = useState(0);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [bookingsLoading, setBookingsLoading] = useState(false);
  const [bookingsError, setBookingsError] = useState("");
  const [bookingTab, setBookingTab] = useState<"upcoming" | "completed" | "cancelled">("upcoming");
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingError, setBookingError] = useState("");
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [createBookingKey, setCreateBookingKey] = useState(() => crypto.randomUUID());
  const [activeTab, setActiveTab] = useState("Home");
  const [authRole, setAuthRole] = useState<"customer" | "owner">("customer");
  const [authIntent, setAuthIntent] = useState<"register" | "login">("login");
  const [ownerSalons, setOwnerSalons] = useState<OwnerSalon[]>([]);
  const [ownerLoading, setOwnerLoading] = useState(false);
  const [ownerError, setOwnerError] = useState("");
  const [ownerBookings, setOwnerBookings] = useState<Booking[]>([]);
  const [ownerBookingsLoading, setOwnerBookingsLoading] = useState(false);
  const [ownerBookingsError, setOwnerBookingsError] = useState("");
  const [ownerRefresh, setOwnerRefresh] = useState(0);
  const [savedSalonIds, setSavedSalonIds] = useState<Set<string>>(() => new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  const selectedBranch = selectedSalon?.branches.find((branch) => branch.id === selectedBranchId) ?? selectedSalon?.branches[0];
  const selected = serviceOptions.filter((service) => selectedServices.includes(service.id));
  const total = selected.reduce((sum, service) => sum + service.price, 0);
  const duration = selected.reduce((sum, service) => sum + service.durationMinutes, 0);
  const selectedBarberName = selectedSlot?.barberName
    ?? availabilitySlots.find(({ barberId }) => barberId === selectedBarber)?.barberName
    ?? (selectedBarber ? "Selected barber" : "Anyone available");
  const preferredTimeRange = getPreferredTimeRange(timePreference, customStartTime, customEndTime);
  const invalidCustomTimeRange = timePreference === "custom"
    && (!preferredTimeRange || customStartTime >= customEndTime);

  useEffect(() => {
    let active = true;
    const storedUser = getStoredUser();
    if (!storedUser) {
      setSessionUser(null);
      setScreen("landing");
      setSessionReady(true);
      return () => { active = false; };
    }

    setSessionReady(false);
    setSessionError("");
    void restoreSession().then((user) => {
      if (!active) return;
      setSessionUser(user);
      setScreen(user?.role === "owner" ? "owner" : user?.role === "customer" ? "home" : "auth");
    }).catch((error: unknown) => {
      if (active) setSessionError(error instanceof Error ? error.message : "Could not restore your session");
    }).finally(() => {
      if (active) setSessionReady(true);
    });
    return () => { active = false; };
  }, [sessionRetry]);

  useEffect(() => {
    const expireSession = () => {
      setSessionUser(null);
      setScreen("auth");
      setPreviousScreen("home");
      setAuthRole("customer");
      setNotice("Your session expired. Please sign in again.");
    };
    window.addEventListener("trimtime:session-expired", expireSession);
    return () => window.removeEventListener("trimtime:session-expired", expireSession);
  }, []);

  useEffect(() => {
    if (!sessionReady || screen !== "home") return;
    let active = true;
    const timer = window.setTimeout(async () => {
      setSalonsLoading(true);
      setSalonsError("");
      try {
        const query = new URLSearchParams({ pageSize: "30" });
        if (search.trim()) query.set("q", search.trim());
        if (category !== "All") query.set("category", category);
        if (location) {
          query.set("latitude", String(location.latitude));
          query.set("longitude", String(location.longitude));
        }
        const result = await apiRequest<{ salons: Salon[] }>(`/salons?${query}`);
        if (active) setSalons(result.salons);
      } catch (error) {
        if (active) setSalonsError(error instanceof Error ? error.message : "Could not load salons");
      } finally {
        if (active) setSalonsLoading(false);
      }
    }, search.trim() ? 250 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [sessionReady, screen, search, category, location, salonRefresh]);

  useEffect(() => {
    if (!sessionReady) return;
    if (!selectedSalon || !selectedBranchId || (screen !== "salon" && screen !== "service")) return;
    let active = true;
    setServicesLoading(true);
    setServicesError("");
    setServiceOptions([]);
    apiRequest<{ services: SalonService[] }>(
      `/salons/${encodeURIComponent(selectedSalon.slug)}/services?branchId=${encodeURIComponent(selectedBranchId)}`,
    ).then(({ services }) => {
      if (active) setServiceOptions(services);
    }).catch((error: unknown) => {
      if (active) setServicesError(error instanceof Error ? error.message : "Could not load salon services");
    }).finally(() => {
      if (active) setServicesLoading(false);
    });
    return () => { active = false; };
  }, [sessionReady, selectedSalon, selectedBranchId, screen]);

  useEffect(() => {
    if (!sessionReady) return;
    if ((screen !== "barber" && screen !== "time") || !selectedSalon || !selectedBranchId || !selectedServices.length) return;
    let active = true;
    setAvailabilityLoading(true);
    setAvailabilityLoaded(false);
    setAvailabilityError("");
    setSelectedSlot(null);
    setAvailabilitySlots([]);
    if (invalidCustomTimeRange) {
      setAvailabilityLoading(false);
      setAvailabilityLoaded(true);
      return () => { active = false; };
    }
    const query = new URLSearchParams({
      branchId: selectedBranchId,
      date: selectedDate,
      serviceIds: selectedServices.join(","),
    });
    if (selectedBarber) query.set("barberId", selectedBarber);
    if (preferredTimeRange) {
      query.set("preferredStartTime", preferredTimeRange.start);
      query.set("preferredEndTime", preferredTimeRange.end);
    }
    apiRequest<{ slots: AvailabilitySlot[] }>(
      `/salons/${encodeURIComponent(selectedSalon.id)}/availability?${query}`,
    ).then(({ slots }) => {
      if (active) {
        setAvailabilitySlots(slots);
        setAvailabilityLoaded(true);
      }
    }).catch((error: unknown) => {
      if (active) setAvailabilityError(error instanceof Error ? error.message : "Could not load appointment times");
    }).finally(() => {
      if (active) setAvailabilityLoading(false);
    });
    return () => { active = false; };
  }, [
    sessionReady,
    screen,
    selectedSalon,
    selectedBranchId,
    selectedServices,
    selectedDate,
    selectedBarber,
    timePreference,
    customStartTime,
    customEndTime,
    invalidCustomTimeRange,
    availabilityRefresh,
  ]);

  useEffect(() => {
    if (!sessionReady) return;
    if (screen !== "bookings") return;
    if (!sessionUser) {
      setBookings([]);
      return;
    }
    let active = true;
    setBookingsLoading(true);
    setBookingsError("");
    apiRequest<{ bookings: Booking[] }>("/customers/me/bookings?pageSize=50", {}, true)
      .then(({ bookings: items }) => { if (active) setBookings(items); })
      .catch((error: unknown) => { if (active) setBookingsError(error instanceof Error ? error.message : "Could not load your bookings"); })
      .finally(() => { if (active) setBookingsLoading(false); });
    return () => { active = false; };
  }, [sessionReady, screen, sessionUser]);

  useEffect(() => {
    if (!sessionReady) return;
    if (screen !== "owner" || sessionUser?.role !== "owner") return;
    let active = true;
    setOwnerLoading(true);
    setOwnerError("");
    setOwnerBookingsLoading(true);
    setOwnerBookingsError("");
    Promise.all([
      apiRequest<{ salons: OwnerSalon[] }>("/owner/salons", {}, true),
      apiRequest<{ bookings: Booking[] }>("/owner/bookings?pageSize=50", {}, true),
    ]).then(([salonsResult, bookingsResult]) => {
      if (!active) return;
      setOwnerSalons(salonsResult.salons);
      setOwnerBookings(bookingsResult.bookings);
    }).catch((error: unknown) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : "Could not load the owner dashboard";
      setOwnerError(message);
      setOwnerBookingsError(message);
    }).finally(() => {
      if (active) {
        setOwnerLoading(false);
        setOwnerBookingsLoading(false);
      }
    });
    return () => { active = false; };
  }, [sessionReady, screen, sessionUser, ownerRefresh]);

  const go = (next: Screen) => {
    let target = next;
    if (!sessionUser && !["home", "salon", "auth"].includes(target)) target = "auth";
    if (sessionUser?.role === "owner" && target !== "owner" && target !== "auth" && target !== "profile") target = "owner";
    if (sessionUser?.role === "customer" && target === "owner") target = "auth";
    if (sessionUser && !["customer", "owner"].includes(sessionUser.role)) target = "auth";

    setPreviousScreen(screen);
    setScreen(target);
    if (target === "home" || target === "bookings" || target === "profile") {
      setActiveTab(target[0].toUpperCase() + target.slice(1));
    }
    setNotice("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const back = () => {
    if (!sessionUser) {
      const guestReturnScreen = previousScreen === "home" || previousScreen === "salon"
        ? previousScreen
        : "landing";
      if (screen === "auth" && authIntent === "register") setScreen("account-type");
      else if (screen === "salon") setScreen("home");
      else if (screen === "auth" || screen === "account-type") setScreen(guestReturnScreen);
      else setScreen("landing");
      setNotice("");
      return;
    }
    if (screen === "confirmed") return go("home");
    setScreen(previousScreen === screen ? "home" : previousScreen);
    setNotice("");
  };
  const requestLocation = () => {
    if (location) {
      setLocation(null);
      setLocationError("");
      return;
    }
    if (!navigator.geolocation) {
      setLocationError("Location is unavailable in this browser. Search by city, locality, or postal code instead.");
      return;
    }
    setLocationLoading(true);
    setLocationError("");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLocation({ latitude: coords.latitude, longitude: coords.longitude });
      setLocationError("");
      setLocationLoading(false);
    }, (error) => {
      setLocationError(error.code === error.PERMISSION_DENIED
        ? "Location permission was denied. Search by city, locality, or postal code instead."
        : "Could not determine your location. Search by city, locality, or postal code instead.");
      setLocationLoading(false);
    }, { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 });
  };
  const signOut = async () => {
    try {
      await apiRequest("/auth/logout", { method: "POST", body: JSON.stringify({ allDevices: true }) }, true);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not sign out from the server");
    } finally {
      clearSession();
      setSessionUser(null);
      setAuthRole("customer");
      setAuthIntent("login");
      setPreviousScreen("home");
      setScreen("landing");
    }
  };
  const toggleService = (id: string) => {
    setSelectedServices((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    setSelectedSlot(null);
    setBookingError("");
    setCreateBookingKey(crypto.randomUUID());
  };
  const chooseSalon = (salon: Salon) => {
    setSelectedSalon(salon);
    setSelectedBranchId(salon.branches[0]?.id ?? "");
    setSelectedDate(dateKey(new Date(), salon.branches[0]?.timezone));
    setSelectedServices([]);
    setSelectedBarber(null);
    setSelectedSlot(null);
    setSelectedBooking(null);
    setTimePreference("any");
    setBookingError("");
    setCreateBookingKey(crypto.randomUUID());
    go("salon");
  };
  const confirmBooking = async () => {
    if (bookingBusy) return;
    if (!selectedSalon || !selectedBranchId || !selectedSlot || selectedServices.length === 0) {
      setBookingError("Choose at least one service and an available time before confirming.");
      return;
    }
    if (!sessionUser) {
      go("auth");
      return;
    }
    setBookingBusy(true);
    setBookingError("");
    try {
      if (selectedBooking) {
        const booking = await apiRequest<Booking>(`/bookings/${selectedBooking.id}/reschedule`, {
          method: "POST",
          body: JSON.stringify({ startsAt: selectedSlot.startsAt, barberId: selectedSlot.barberId }),
        }, true);
        setSelectedBooking(booking);
        setNotice("Your appointment has been rescheduled.");
      } else {
        const booking = await apiRequest<Booking>("/bookings", {
          method: "POST",
          headers: { "Idempotency-Key": createBookingKey },
          body: JSON.stringify({
            salonId: selectedSalon.id,
            branchId: selectedBranchId,
            serviceIds: selectedServices,
            barberId: selectedSlot.barberId,
            startsAt: selectedSlot.startsAt,
          }),
        }, true);
        setSelectedBooking(booking);
        setCreateBookingKey(crypto.randomUUID());
      }
      go("confirmed");
    } catch (error) {
      if (error instanceof ApiError && error.code === "SLOT_UNAVAILABLE") {
        setSelectedSlot(null);
        setAvailabilityRefresh((value) => value + 1);
        setBookingError("That time was just booked. Choose another available time.");
        go("time");
      } else {
        setBookingError(error instanceof Error ? error.message : "Could not save your booking. Please try again.");
      }
    } finally {
      setBookingBusy(false);
    }
  };
  const setSalonSaved = (salonId: string, isSaved: boolean) => {
    setSavedSalonIds((current) => {
      const next = new Set(current);
      if (isSaved) next.add(salonId);
      else next.delete(salonId);
      return next;
    });
  };
  const cancelBooking = async (booking: Booking) => {
    setBookingBusy(true);
    setBookingsError("");
    try {
      await apiRequest(`/bookings/${booking.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelled by customer" }),
      }, true);
      setBookings((items) => items.map((item) => item.id === booking.id ? { ...item, status: "cancelled", cancellationReason: "Cancelled by customer" } : item));
    } catch (error) {
      setBookingsError(error instanceof Error ? error.message : "Could not cancel this booking");
    } finally {
      setBookingBusy(false);
    }
  };
  const startReschedule = async (booking: Booking) => {
    const foundSalon = salons.find(({ id }) => id === booking.salonId);
    const salon = foundSalon ?? await apiRequest<Salon>(`/salons/${encodeURIComponent(booking.salonSlug)}`);
    if (!salon || !booking.startsAt) {
      setBookingsError("That salon is no longer available for rescheduling.");
      return;
    }
    const { services } = await apiRequest<{ services: SalonService[] }>(
      `/salons/${encodeURIComponent(salon.slug)}/services?branchId=${encodeURIComponent(booking.branchId)}`,
    );
    setSelectedSalon(salon);
    setSelectedBranchId(booking.branchId);
    setServiceOptions(services);
    setSelectedServices(booking.services.flatMap(({ id }) => id ? [id] : []));
    setSelectedBarber(booking.barberId);
    setSelectedDate(dateKey(new Date(booking.startsAt), booking.branchTimezone));
    setSelectedBooking(booking);
    setBookingError("");
    go("time");
  };
  const title = {
    landing: "TrimTime",
    "account-type": "Create your account",
    home: "Find your next look",
    salon: "Salon details",
    service: "Select service",
    barber: "Choose your barber",
    time: "Pick a time",
    review: "Review booking",
    confirmed: "You’re all set!",
    bookings: "Your bookings",
    profile: "Your profile",
    auth: "Sign in to TrimTime",
    owner: "Salon owner dashboard",
  }[screen];

  if (!sessionReady) {
    return <main className="app-backdrop"><div className="phone-shell"><section className="auth-panel" role="status"><div className="review-icon lilac"><Scissors size={20} /></div><h1 className="flow-title">Welcome back to TrimTime</h1><p className="flow-subtitle">Checking your secure session…</p></section></div></main>;
  }
  if (sessionError) {
    return <main className="app-backdrop"><div className="phone-shell"><section className="auth-panel" role="alert"><div className="review-icon lilac"><Scissors size={20} /></div><h1 className="flow-title">Could not restore your session</h1><p className="flow-subtitle">{sessionError}</p><button className="primary-button full-button" onClick={() => setSessionRetry((attempt) => attempt + 1)}>Retry</button></section></div></main>;
  }

  return (
    <main className="app-backdrop">
      <div className={`phone-shell ${screen === "landing" ? "landing-shell" : ""}`}>
        <header className={`topbar ${screen === "landing" ? "landing-topbar" : ""}`}>
          {screen === "landing" ? (
            <>
              <button className="brand-lockup" aria-label="TrimTime home" onClick={() => setScreen("landing")}><span className="brand-mark"><Scissors size={21} strokeWidth={2.2} /></span><span>Trim<span>Time</span></span></button>
              <nav className="landing-links" aria-label="Landing page"><a href="#how-it-works">How it works</a><a href="#for-salons">For salons</a></nav>
              <div className="landing-actions"><button className="landing-signin" onClick={() => { setPreviousScreen("landing"); setAuthIntent("login"); setScreen("auth"); }}>Sign in</button><button className="landing-create" onClick={() => { setPreviousScreen("landing"); setScreen("account-type"); }}>Create account <ArrowRight size={15} /></button></div>
            </>
          ) : screen === "home" ? (
            <>
              <button className="brand-lockup" aria-label="TrimTime home" onClick={() => go("home")}><span className="brand-mark"><Scissors size={21} strokeWidth={2.2} /></span><span>Trim<span>Time</span></span></button>
              <button className="avatar-button" onClick={() => go(sessionUser ? "profile" : "auth")} aria-label={sessionUser ? "Open profile" : "Sign in"}><UserRound size={20} /><span className="online-dot" /></button>
            </>
          ) : (
            <>
              <button className="icon-button" aria-label="Go back" onClick={back}><ArrowLeft size={21} /></button>
              <div className="topbar-title">{title}</div>
              {screen === "auth" || screen === "account-type" ? <span className="topbar-end-spacer" /> : <button className="icon-button" aria-label="More options" onClick={() => setMenuOpen((open) => !open)}><Menu size={21} /></button>}
            </>
          )}
        </header>

        <section className="page-content" key={screen}>
          {screen === "landing" && <WelcomeScreen onSignIn={() => { setPreviousScreen("landing"); setAuthIntent("login"); setScreen("auth"); }} onCreateAccount={() => { setPreviousScreen("landing"); setScreen("account-type"); }} onBrowse={() => setScreen("home")} />}
          {screen === "account-type" && <AccountTypeScreen onSelect={(role) => { setAuthRole(role); setAuthIntent("register"); setScreen("auth"); }} />}
          {screen === "home" && <HomeScreen search={search} setSearch={setSearch} category={category} setCategory={setCategory} chooseSalon={chooseSalon} salons={salons} loading={salonsLoading} error={salonsError} retry={() => setSalonRefresh((value) => value + 1)} savedSalonIds={savedSalonIds} setSalonSaved={setSalonSaved} searchOpen={searchOpen} setSearchOpen={setSearchOpen} locationLabel={location ? "Current location" : "Choose a city or use location"} locationLoading={locationLoading} locationError={locationError} hasCoordinates={Boolean(location)} onLocationAction={requestLocation} />}
          {screen === "salon" && selectedSalon && <SalonScreen salon={selectedSalon} branch={selectedBranch} setBranchId={(id) => { setSelectedBranchId(id); setSelectedServices([]); setSelectedSlot(null); setCreateBookingKey(crypto.randomUUID()); }} services={serviceOptions} servicesLoading={servicesLoading} servicesError={servicesError} go={go} saved={savedSalonIds.has(selectedSalon.id)} setSaved={(value) => setSalonSaved(selectedSalon.id, value)} />}
          {screen === "service" && <ServiceScreen serviceOptions={serviceOptions} loading={servicesLoading} error={servicesError} selectedServices={selectedServices} toggleService={toggleService} total={total} duration={duration} go={go} />}
          {screen === "barber" && <BarberScreen selectedBarber={selectedBarber} setSelectedBarber={(id) => { setSelectedBarber(id); setSelectedSlot(null); setCreateBookingKey(crypto.randomUUID()); }} slots={availabilitySlots} loading={availabilityLoading} loaded={availabilityLoaded} error={availabilityError} go={go} />}
          {screen === "time" && <TimeScreen
            timezone={selectedBranch?.timezone ?? "UTC"}
            duration={duration}
            selectedBarber={selectedBarber}
            selectedDate={selectedDate}
            setSelectedDate={(date) => { setSelectedDate(date); setSelectedSlot(null); setBookingError(""); setCreateBookingKey(crypto.randomUUID()); }}
            timePreference={timePreference}
            setTimePreference={(value) => { setTimePreference(value); setSelectedSlot(null); setBookingError(""); setCreateBookingKey(crypto.randomUUID()); }}
            customStartTime={customStartTime}
            setCustomStartTime={(value) => { setCustomStartTime(value); setSelectedSlot(null); setBookingError(""); setCreateBookingKey(crypto.randomUUID()); }}
            customEndTime={customEndTime}
            setCustomEndTime={(value) => { setCustomEndTime(value); setSelectedSlot(null); setBookingError(""); setCreateBookingKey(crypto.randomUUID()); }}
            selectedSlot={selectedSlot}
            setSelectedSlot={(slot) => { setSelectedSlot(slot); setBookingError(""); setCreateBookingKey(crypto.randomUUID()); }}
            slots={availabilitySlots}
            loading={availabilityLoading}
            loaded={availabilityLoaded}
            error={availabilityError}
            bookingError={bookingError}
            go={go}
          />}
          {screen === "review" && <ReviewScreen salon={selectedSalon} branch={selectedBranch} selected={selected} total={total} duration={duration} selectedBarber={selectedBarberName} selectedSlot={selectedSlot} selectedDate={selectedDate} timezone={selectedBranch?.timezone ?? "UTC"} bookingError={bookingError} go={go} onConfirm={confirmBooking} busy={bookingBusy} />}
          {screen === "confirmed" && <ConfirmedScreen booking={selectedBooking} go={go} />}
          {screen === "auth" && <AuthScreen role={authRole} setRole={setAuthRole} intent={authIntent} onCreateAccount={() => setScreen("account-type")} onSignIn={() => setAuthIntent("login")} onAuthenticated={(session) => { storeSession(session); setSessionUser(session.user); setScreen(session.user.role === "owner" ? "owner" : previousScreen); }} />}
          {screen === "bookings" && <BookingsScreen bookings={bookings} loading={bookingsLoading} error={bookingsError} tab={bookingTab} setTab={setBookingTab} signedIn={Boolean(sessionUser)} busy={bookingBusy} go={go} onCancel={cancelBooking} onReschedule={(booking) => { void startReschedule(booking).catch((error: unknown) => setBookingsError(error instanceof Error ? error.message : "Could not start rescheduling")); }} />}
          {screen === "owner" && sessionUser?.role === "owner" && <OwnerDashboard
            salons={ownerSalons}
            loading={ownerLoading}
            error={ownerError}
            bookings={ownerBookings}
            bookingsLoading={ownerBookingsLoading}
            bookingsError={ownerBookingsError}
            onRefresh={() => setOwnerRefresh((value) => value + 1)}
            onSalonCreated={(salon) => setOwnerSalons((current) => [salon, ...current])}
            onBookingsChanged={(updated) => setOwnerBookings((current) => current.map((booking) => booking.id === updated.id ? updated : booking))}
            onSignOut={() => { void signOut(); }}
          />}
          {screen === "profile" && <ProfileScreen user={sessionUser} onSignOut={() => { void signOut(); }} />}
        </section>

        {screen !== "landing" && screen !== "account-type" && screen !== "service" && screen !== "barber" && screen !== "time" && screen !== "review" && screen !== "confirmed" && screen !== "auth" && screen !== "owner" && (
          <nav className="bottom-nav" aria-label="Main navigation">
            {([
              ["Home", Home, "home"],
              ["Bookings", CalendarDays, "bookings"],
              ["Profile", UserRound, "profile"],
            ] as [string, IconType, Screen][]).map(([label, Icon, target]) => (
              <button key={label} className={`nav-item ${activeTab === label ? "active" : ""}`} onClick={() => { setActiveTab(label); go(target); }}><Icon size={20} strokeWidth={activeTab === label ? 2.5 : 1.8} /><span>{label}</span></button>
            ))}
          </nav>
        )}
        {menuOpen && <div className="popover"><a href="mailto:support@trimtime.app"><CircleHelp size={17} /> Contact support</a><button onClick={() => { setMenuOpen(false); go("profile"); }}><Settings size={17} /> Settings</button><button onClick={() => setMenuOpen(false)}><X size={17} /> Close</button></div>}
        {notice && <div className="toast" role="status">{notice}</div>}
        <div className="home-indicator" />
      </div>
    </main>
  );
}

function HomeScreen({ search, setSearch, category, setCategory, chooseSalon, salons, loading, error, retry, savedSalonIds, setSalonSaved, searchOpen, setSearchOpen, locationLabel, locationLoading, locationError, hasCoordinates, onLocationAction }: {
  search: string; setSearch: (value: string) => void; category: string; setCategory: (value: string) => void;
  chooseSalon: (salon: Salon) => void; salons: Salon[]; loading: boolean; error: string; retry: () => void;
  savedSalonIds: ReadonlySet<string>; setSalonSaved: (salonId: string, isSaved: boolean) => void; searchOpen: boolean; setSearchOpen: (value: boolean) => void;
  locationLabel: string; locationLoading: boolean; locationError: string; hasCoordinates: boolean; onLocationAction: () => void;
}) {
  const filteredSalons = salons;
  const heroImage = getAssetUrl(filteredSalons.find(({ imageUrl }) => imageUrl)?.imageUrl);
  return <>
    <div className="location-row"><div className="location-icon"><MapPin size={16} /></div><div><span className="eyebrow">YOUR LOCATION</span><span className="location-select">{locationLabel}<ChevronDown size={14} /></span></div><button className="location-action" aria-label={locationLoading ? "Getting your location" : hasCoordinates ? "Search by city or postal code" : "Use my current location"} disabled={locationLoading} onClick={onLocationAction}>{locationLoading ? "…" : <Compass size={18} />}</button></div>
    <p className="location-help">{hasCoordinates ? "Your location is used only to find nearby salons." : "Search by salon, service, city, locality, or postal code."}</p>
    {locationError && <p className="api-error" role="alert">{locationError}</p>}
    <div className="greeting"><div><p className="eyebrow">{new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(new Date()).toUpperCase()}</p><h1>Find your next look<br />with TrimTime<span className="wave"> ✦</span></h1></div><div className="sunburst">✳</div></div>

    <label className="search-field"><Search size={19} /><input value={search} onChange={(event) => setSearch(event.target.value)} onFocus={() => setSearchOpen(true)} placeholder="Search salons, services, city or postal code..." /><button aria-label="Search" onClick={() => setSearchOpen(!searchOpen)}><ArrowRight size={17} /></button></label>
    {searchOpen && search && <div className="search-hint"><Search size={15} /> Showing salons matching “{search}” <button onClick={() => { setSearch(""); setSearchOpen(false); }}>Clear</button></div>}

    <div className="hero-card" onClick={() => filteredSalons[0] && chooseSalon(filteredSalons[0])}>
      <div className="hero-copy"><span className="hero-pill"><Sparkles size={12} /> YOUR MOMENT, YOUR STYLE</span><h2>A little trim.<br />A lot of <em>confidence.</em></h2><p>Find your new favourite barber nearby.</p><button className="hero-cta">Explore salons <ArrowRight size={15} /></button></div>
      <div className="hero-photo">{heroImage ? <img src={heroImage} alt="Featured salon" /> : <div className="salon-placeholder hero-placeholder"><Scissors size={44} /></div>}<div className="hero-photo-shape" /></div>
      <span className="hero-sparkle sparkle-one">✦</span><span className="hero-sparkle sparkle-two">✳</span>
    </div>

    <div className="section-heading category-heading"><div><p className="eyebrow">FIND YOUR STYLE</p><h2>What are you looking for?</h2></div><button className="text-link" onClick={() => { setCategory("All"); }}>View all</button></div>
    <div className="category-list">
      {categories.map(({ title, icon: Icon }, index) => <button key={title} className={`category-card ${category === title ? "chosen" : ""}`} onClick={() => setCategory(category === title ? "All" : title)}>
        <span className={`category-icon category-${index}`}><Icon size={21} strokeWidth={1.8} /></span><span>{title}</span>
      </button>)}
    </div>

    <div className="section-heading salon-heading"><div><p className="eyebrow">{search ? "SEARCH RESULTS" : hasCoordinates ? "CURATED FOR YOU" : "DISCOVER TRIMTIME"}</p><h2>{search ? "Matching salons" : hasCoordinates ? "Nearby salons" : "Salons to explore"} <span className="tiny-spark">✦</span></h2></div><button className="text-link" onClick={() => filteredSalons[0] && chooseSalon(filteredSalons[0])}>See all <ArrowRight size={14} /></button></div>
    <div className="salon-list">
      {loading && <div className="empty-search" role="status">Finding nearby salons…</div>}
      {error && <div className="empty-search" role="alert"><strong>Salons could not be loaded</strong><span>{error}</span><button className="text-link" onClick={retry}>Try again</button></div>}
      {filteredSalons.map((salon) => {
        const branch = salon.branches[0];
        const distance = branch?.distanceMeters == null ? branch?.city ?? "" : `${(branch.distanceMeters / 1000).toFixed(1)} km`;
        const isSaved = savedSalonIds.has(salon.id);
        return <article className="salon-card" key={salon.id} onClick={() => chooseSalon(salon)}>
        <div className="salon-image">{salon.imageUrl ? <img src={getAssetUrl(salon.imageUrl)!} alt={`${salon.name} salon`} /> : <div className="salon-placeholder"><Scissors size={32} /></div>}<span className="salon-badge">{salon.rating ? `${salon.rating.toFixed(1)} RATED` : "SALON"}</span><button className={`save-button ${isSaved ? "saved" : ""}`} aria-label={isSaved ? `Remove ${salon.name} from saved` : `Save ${salon.name}`} onClick={(event) => { event.stopPropagation(); setSalonSaved(salon.id, !isSaved); }}><Heart size={17} fill={isSaved ? "currentColor" : "none"} /></button></div>
        <div className="salon-info"><div className="salon-title-row"><h3>{salon.name}</h3><span className="rating"><Star size={13} fill="currentColor" /> {salon.rating ? salon.rating.toFixed(1) : "New"} <small>({salon.reviewCount})</small></span></div><p className="salon-location">{[branch?.locality, branch?.city].filter(Boolean).join(" · ")} {distance && `· ${distance}`}</p><div className="salon-meta"><span><MapPin size={13} /> {salon.branches.length} {salon.branches.length === 1 ? "branch" : "branches"}</span><span className="meta-divider" /><span><Star size={13} /> {salon.reviewCount} reviews</span></div>
        </div>
      </article>;
      })}
      {!loading && !error && filteredSalons.length === 0 && <div className="empty-search"><Search size={22} /><strong>No salons found</strong><span>Try another salon, service, city, locality, or postal code.</span></div>}
    </div>
    <div className="bottom-spacer" />
  </>;
}

function SalonScreen({ salon, branch, setBranchId, services, servicesLoading, servicesError, go, saved, setSaved }: {
  salon: Salon; branch: SalonBranch | undefined; setBranchId: (id: string) => void; services: SalonService[];
  servicesLoading: boolean; servicesError: string; go: (screen: Screen) => void; saved: boolean; setSaved: (value: boolean) => void;
}) {
  const canBook = !servicesLoading && !servicesError && services.length > 0;
  return <>
    <div className="salon-cover">{salon.imageUrl ? <img src={getAssetUrl(salon.imageUrl)!} alt={`${salon.name} salon`} /> : <div className="salon-placeholder"><Scissors size={40} /></div>}<span className="cover-shade" /><span className="cover-verified"><ShieldCheck size={14} /> VERIFIED SALON</span><button className="cover-save" aria-label={saved ? `Remove ${salon.name} from saved` : `Save ${salon.name}`} onClick={() => setSaved(!saved)}><Heart size={19} fill={saved ? "currentColor" : "none"} /></button></div>
    <div className="salon-detail-title"><div><h1>{salon.name}</h1><p><MapPin size={14} /> {[branch?.addressLine1, branch?.locality, branch?.city].filter(Boolean).join(", ")}</p></div><span className="rating-pill"><Star size={14} fill="currentColor" /> {salon.rating ? salon.rating.toFixed(1) : "New"} <small>({salon.reviewCount})</small></span></div>
    {salon.branches.length > 1 && <label className="branch-select">Choose branch<select value={branch?.id ?? ""} onChange={(event) => setBranchId(event.target.value)}>{salon.branches.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.city}</option>)}</select></label>}
    <div className="salon-highlights"><span><MapPin size={16} /> {branch?.locality}, {branch?.city}</span><span><UsersRound size={16} /> {salon.branches.length} {salon.branches.length === 1 ? "location" : "locations"}</span><span><Star size={16} /> {salon.reviewCount} reviews</span></div>
    {branch?.phone && <a className="salon-contact-link" href={`tel:${branch.phone}`}>Call {branch.phone}</a>}
    {branch?.openingHours && branch.openingHours.length > 0 && <section className="salon-hours">
      <div className="section-heading inside-heading"><div><p className="eyebrow">PLAN YOUR VISIT</p><h2>Opening hours</h2></div></div>
      <div className="salon-hours-list">{branch.openingHours.map(({ dayOfWeek, isClosed, opensAt, closesAt }) => <div key={dayOfWeek}><span>{weekDays[dayOfWeek] ?? `Day ${dayOfWeek}`}</span><strong>{isClosed || !opensAt || !closesAt ? "Closed" : `${openingTimeLabel(opensAt)} – ${openingTimeLabel(closesAt)}`}</strong></div>)}</div>
    </section>}
    <div className="section-heading inside-heading"><div><p className="eyebrow">THE MENU</p><h2>Services</h2></div><button className="text-link" onClick={() => go("service")}>See all</button></div>
    {servicesLoading && <div className="empty-search" role="status">Loading services…</div>}
    {servicesError && <div className="empty-search" role="alert">{servicesError}</div>}
    <div className="mini-service-list">{services.slice(0, 3).map((service) => <div className="mini-service" key={service.id}><div className="mini-service-icon"><Scissors size={18} /></div><div><strong>{service.name}</strong><span>{service.durationMinutes} min</span></div><b>{service.currency} {service.price}</b></div>)}</div>
    {!servicesLoading && !servicesError && !services.length && <div className="empty-search"><strong>No services listed yet</strong><span>This salon hasn’t added any bookable services.</span></div>}
    <div className="salon-about"><p className="eyebrow">ABOUT US</p><p>{salon.description || "Explore available services and appointment times at this salon."}</p></div>
    <div className="sticky-cta"><button className="primary-button" disabled={!canBook} onClick={() => go("service")}>{servicesLoading ? "Loading services…" : servicesError ? "Services unavailable" : services.length ? "Book Service" : "No services available"} {canBook && <ArrowRight size={17} />}</button>{branch?.phone && <a className="round-outline" href={`tel:${branch.phone}`} aria-label={`Call ${salon.name}`}><Phone size={19} /></a>}</div>
  </>;
}

function ServiceScreen({ serviceOptions, loading, error, selectedServices, toggleService, total, duration, go }: {
  serviceOptions: SalonService[]; loading: boolean; error: string; selectedServices: string[];
  toggleService: (id: string) => void; total: number; duration: number; go: (screen: Screen) => void;
}) {
  return <>
    <div className="step-progress"><span className="step-active" /><span /><span /><span /></div>
    <p className="flow-caption">SALON SERVICES <span>·</span> STEP 1 OF 4</p>
    <h1 className="flow-title">Pick your service</h1><p className="flow-subtitle">Choose what you’d like today. You can add more than one.</p>
    <div className="selection-summary"><span><Scissors size={16} /> {selectedServices.length} selected</span><span>{duration} min total</span></div>
    {loading && <div className="empty-search" role="status">Loading services…</div>}
    {error && <div className="empty-search" role="alert">{error}</div>}
    <div className="service-cards">{serviceOptions.map((service, index) => {
      const selected = selectedServices.includes(service.id);
      const Icon = serviceIcons[index % serviceIcons.length]!;
      return <button key={service.id} className={`service-card ${selected ? "selected" : ""}`} onClick={() => toggleService(service.id)}>
        <span className={`service-icon service-icon-${index % 4}`}><Icon size={21} /></span><span className="service-copy"><strong>{service.name}</strong><small>{service.description}</small><span className="service-duration"><Clock3 size={12} /> {service.durationMinutes} min</span></span><span className="service-price">{service.currency} {service.price}<span className={`service-check ${selected ? "checked" : ""}`}>{selected ? <Check size={14} /> : <Plus size={14} />}</span></span>
      </button>;
    })}</div>
    {!loading && !error && !serviceOptions.length && <div className="empty-search">No services are listed for this branch.</div>}
    <div className="sticky-cta service-sticky"><div className="sticky-total"><span>Total</span><strong>{serviceOptions.find((service) => selectedServices.includes(service.id))?.currency ?? ""} {total}</strong><small>{selectedServices.length ? `${duration} minutes selected` : "Select a service to continue"}</small></div><button className="primary-button" disabled={!selectedServices.length || loading || Boolean(error)} onClick={() => go("barber")}>{selectedServices.length ? "Choose barber" : "Choose a service"} <ArrowRight size={17} /></button></div>
  </>;
}

function BarberScreen({ selectedBarber, setSelectedBarber, slots, loading, loaded, error, go }: {
  selectedBarber: string | null; setSelectedBarber: (id: string | null) => void;
  slots: AvailabilitySlot[]; loading: boolean; loaded: boolean; error: string; go: (screen: Screen) => void;
}) {
  const barbers = [...new Map(slots.map((slot) => [slot.barberId, slot])).values()];
  return <>
    <div className="step-progress"><span className="step-active" /><span className="step-active" /><span /><span /></div>
    <p className="flow-caption">AVAILABLE BARBERS <span>·</span> STEP 2 OF 4</p><h1 className="flow-title">Who’s your barber?</h1><p className="flow-subtitle">Pick someone available for your selected services or let us choose.</p>
    <button className={`barber-card any-barber ${selectedBarber === null ? "selected" : ""}`} onClick={() => setSelectedBarber(null)}><span className="any-avatar"><Sparkles size={20} /></span><span className="barber-copy"><strong>Anyone available</strong><small>Choose from current availability</small></span><span className="radio-check">{selectedBarber === null && <Check size={13} />}</span></button>
    <div className="list-label">AVAILABLE FOR YOUR SERVICES <span>{barbers.length}</span></div>
    {loading && <div className="empty-search" role="status">Checking salon availability…</div>}
    {error && <div className="empty-search" role="alert">{error}</div>}
    {loaded && !loading && !barbers.length && <div className="empty-search">No barbers have available times for this date and service selection.</div>}
    <div className="barber-list">{barbers.map((barber) => <button className={`barber-card ${selectedBarber === barber.barberId ? "selected" : ""}`} key={barber.barberId} onClick={() => setSelectedBarber(barber.barberId)}><span className="barber-avatar barber-avatar-placeholder"><UserRound size={22} /></span><span className="barber-copy"><strong>{barber.barberName}</strong><small>Available for selected services</small></span><span className="radio-check">{selectedBarber === barber.barberId && <Check size={13} />}</span></button>)}</div>
    <div className="barber-note"><ShieldCheck size={16} /><span>Availability is checked against salon hours, barber breaks and chairs.</span></div>
    <div className="sticky-cta"><div className="sticky-total"><small>{loading ? "Checking live barber availability…" : slots.length ? "Available times are ready" : "No available barber for these services and date"}</small></div><button className="primary-button" disabled={loading || !loaded || !slots.length} onClick={() => go("time")}>Choose time <ArrowRight size={17} /></button></div>
  </>;
}

function TimeScreen({
  timezone,
  duration,
  selectedBarber,
  selectedDate,
  setSelectedDate,
  timePreference,
  setTimePreference,
  customStartTime,
  setCustomStartTime,
  customEndTime,
  setCustomEndTime,
  selectedSlot,
  setSelectedSlot,
  slots,
  loading,
  loaded,
  error,
  bookingError,
  go,
}: {
  timezone: string; selectedBarber: string | null; selectedDate: string; setSelectedDate: (date: string) => void;
  duration: number;
  timePreference: TimePreference; setTimePreference: (preference: TimePreference) => void;
  customStartTime: string; setCustomStartTime: (time: string) => void;
  customEndTime: string; setCustomEndTime: (time: string) => void;
  selectedSlot: AvailabilitySlot | null; setSelectedSlot: (slot: AvailabilitySlot) => void;
  slots: AvailabilitySlot[]; loading: boolean; loaded: boolean; error: string; bookingError: string; go: (screen: Screen) => void;
}) {
  const availableSlots = [...new Map(slots.map((slot) => [slot.startsAt, slot])).values()];
  const today = dateKey(new Date(), timezone);
  const tomorrow = addDays(today, 1);
  const selectedRange = getPreferredTimeRange(timePreference, customStartTime, customEndTime);
  const selectedBarberName = selectedSlot?.barberName
    ?? slots.find(({ barberId }) => barberId === selectedBarber)?.barberName
    ?? "Anyone available";
  const selectedDateLabel = formatBookingDate(selectedDate, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).toUpperCase();
  const canReview = Boolean(selectedSlot) && !loading && loaded;
  const bookingButtonHelp = loading
    ? "Waiting for live availability from the salon."
    : error
      ? "Availability could not be loaded. Fix the error above before continuing."
      : !selectedSlot
        ? "Select an available appointment time to review your booking."
        : "Review the appointment details before confirming.";
  return <>
    <div className="step-progress"><span className="step-active" /><span className="step-active" /><span className="step-active" /><span /></div>
    <p className="flow-caption">APPOINTMENT TIME <span>·</span> STEP 3 OF 4</p><h1 className="flow-title">When works for you?</h1><p className="flow-subtitle">Choose from live appointment availability.</p>
    <div className="date-heading"><div><p className="eyebrow">SALON LOCAL DATE</p><h2>Choose a day</h2></div></div>
    <div className="date-controls">
      <button className={`date-quick ${selectedDate === today ? "selected" : ""}`} onClick={() => setSelectedDate(today)}>Today</button>
      <button className={`date-quick ${selectedDate === tomorrow ? "selected" : ""}`} onClick={() => setSelectedDate(tomorrow)}>Tomorrow</button>
      <label className="date-calendar"><CalendarDays size={16} /><span>Choose date</span><input aria-label="Choose appointment date" type="date" min={today} value={selectedDate} onChange={(event) => { if (event.target.value) setSelectedDate(event.target.value); }} /></label>
    </div>
    <div className="time-preference">
      <label className="auth-field">Preferred time range
        <select value={timePreference} onChange={(event) => setTimePreference(event.target.value as TimePreference)}>
          <option value="any">Any available time</option>
          <option value="early-morning">Early morning (6:00–9:00)</option>
          <option value="morning">Morning (9:00–12:00)</option>
          <option value="afternoon">Afternoon (12:00–5:00)</option>
          <option value="evening">Evening (5:00–11:00)</option>
          <option value="custom">Custom time range</option>
        </select>
      </label>
      {timePreference === "custom" && <div className="time-range-fields">
        <label className="auth-field">From<input aria-label="Preferred start time" type="time" value={customStartTime} onChange={(event) => setCustomStartTime(event.target.value)} /></label>
        <label className="auth-field">Until<input aria-label="Preferred end time" type="time" value={customEndTime} onChange={(event) => setCustomEndTime(event.target.value)} /></label>
      </div>}
      {timePreference === "custom" && !selectedRange && <p className="api-error" role="alert">Choose an end time later than the start time.</p>}
    </div>
    <div className="time-heading"><div><p className="eyebrow">{selectedDateLabel}{selectedRange ? ` · ${openingTimeLabel(selectedRange.start)}–${openingTimeLabel(selectedRange.end)}` : ""}</p><h2>Available times</h2></div><span className="slots-left">{availableSlots.length} slots</span></div>
    <p className="booking-duration"><Clock3 size={14} /> {duration} min service time · {selectedBarber ? selectedBarberName : "Any available barber"}</p>
    {loading && <div className="empty-search" role="status">Checking live salon availability…</div>}
    {error && <div className="empty-search" role="alert">{error}</div>}
    {bookingError && <div className="empty-search" role="alert">{bookingError}</div>}
    {loaded && !loading && !availableSlots.length && !error && <div className="empty-search"><strong>No available times in this range</strong><span>Change the date or time preference to see other live appointment slots.</span></div>}
    <div className="time-grid">{availableSlots.map((slot) => {
      const label = localTimeLabel(slot.startsAt, timezone);
      const selected = selectedSlot?.startsAt === slot.startsAt && selectedSlot.barberId === slot.barberId;
      return <button key={`${slot.startsAt}-${slot.barberId}`} className={`time-slot ${selected ? "selected" : ""}`} aria-pressed={selected} onClick={() => setSelectedSlot(slot)}>{label}</button>;
    })}</div>
    <div className="time-barber-line"><span className="barber-avatar barber-avatar-placeholder"><UserRound size={18} /></span><span>With <strong>{selectedBarberName}</strong></span><button onClick={() => go("barber")}>Change</button></div>
    <div className="sticky-cta booking-sticky-cta">
      <p className="booking-cta-help" id="booking-cta-help">{bookingButtonHelp}</p>
      <button className="primary-button" aria-describedby="booking-cta-help" disabled={!canReview} onClick={() => go("review")}>Book Service <ArrowRight size={17} /></button>
    </div>
  </>;
}

function ReviewScreen({ salon, branch, selected, total, duration, selectedBarber, selectedSlot, selectedDate, timezone, bookingError, go, onConfirm, busy }: {
  salon: Salon | null; branch: SalonBranch | undefined; selected: SalonService[]; total: number; duration: number;
  selectedBarber: string; selectedSlot: AvailabilitySlot | null; selectedDate: string; timezone: string; bookingError: string; go: (screen: Screen) => void;
  onConfirm: () => void; busy: boolean;
}) {
  return <>
    <p className="flow-caption">ONE LAST LOOK</p><h1 className="flow-title">Your next great cut.</h1><p className="flow-subtitle">Everything look right? You can change any detail before confirming.</p>
    <div className="review-salon-card">{salon?.imageUrl ? <img src={getAssetUrl(salon.imageUrl)!} alt="" /> : <div className="salon-placeholder review-image-placeholder"><Scissors size={18} /></div>}<div><span className="eyebrow">YOUR SALON</span><strong>{salon?.name}</strong><span><MapPin size={13} /> {[branch?.addressLine1, branch?.locality, branch?.city].filter(Boolean).join(", ")}</span></div><button onClick={() => go("salon")} aria-label="Edit salon"><ChevronRight size={18} /></button></div>
    <div className="review-card"><div className="review-section-head"><strong>Appointment details</strong><button onClick={() => go("service")}>EDIT</button></div>
      <div className="review-detail"><span className="review-icon"><Scissors size={16} /></span><div><span className="eyebrow">YOUR SERVICE</span>{selected.map((service) => <div className="review-service-line" key={service.id}><strong>{service.name}</strong><span>{service.durationMinutes} min</span><b>{service.currency} {service.price}</b></div>)}</div></div>
      <div className="review-detail"><span className="review-icon lilac"><UserRound size={16} /></span><div><span className="eyebrow">YOUR BARBER</span><strong>{selectedBarber}</strong></div><button className="change-link" onClick={() => go("barber")}>Change</button></div>
      <div className="review-detail"><span className="review-icon pink"><CalendarDays size={16} /></span><div><span className="eyebrow">DATE & TIME</span><strong>{selectedSlot ? `${formatBookingDate(selectedDate, { weekday: "short", month: "short", day: "numeric" }, "UTC")} · ${localTimeLabel(selectedSlot.startsAt, timezone)}–${localTimeLabel(selectedSlot.endsAt, timezone)}` : "Choose an available time"}</strong></div><button className="change-link" onClick={() => go("time")}>Change</button></div>
    </div>
    <div className="price-card"><div><span>Service total</span><strong>{selected[0]?.currency} {total}</strong></div><div><span>Duration</span><strong>~{duration} min</strong></div><div className="price-divider" /><div className="price-total"><span>Pay at salon</span><strong>{selected[0]?.currency} {total}</strong></div></div>
    <div className="policy-note"><ShieldCheck size={17} /><span>The salon must confirm your booking request. You can cancel upcoming appointments from Bookings.</span></div>
    {bookingError && <p className="api-error" role="alert">{bookingError}</p>}
    <div className="sticky-cta"><button className="primary-button" disabled={!selectedSlot || busy} onClick={onConfirm}>{busy ? "Creating booking…" : "CONFIRM BOOKING"} <ArrowRight size={17} /></button></div>
  </>;
}

function ConfirmedScreen({ booking, go }: { booking: Booking | null; go: (screen: Screen) => void }) {
  return <div className="success-screen"><div className="success-confetti confetti-a">✦</div><div className="success-confetti confetti-b">✳</div><div className="success-ring"><Check size={34} strokeWidth={2.4} /></div><span className="success-kicker">{booking?.status === "rescheduled" ? "APPOINTMENT UPDATED" : "BOOKING REQUEST SENT"}</span><h1>{booking?.status === "rescheduled" ? "Your time has<br />been updated." : "You’re all set."}</h1><p className="success-intro">{booking?.status === "pending" ? "Your request is waiting for the salon to confirm." : "Your booking details are ready."}</p><div className="token-card"><span className="token-label">BOOKING REFERENCE</span><strong>{booking?.reference ?? "—"}</strong><span className="token-divider" /><div className="token-appointment"><CalendarDays size={17} /><span>{booking?.startsAt ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: booking.branchTimezone }).format(new Date(booking.startsAt)) : "Appointment time unavailable"}</span></div><div className="token-appointment"><MapPin size={17} /><span>{booking?.salonName} · {booking?.branchName}</span></div></div><div className="confirmed-reminder"><div className="reminder-icon"><Clock3 size={17} /></div><span>Status: <strong>{booking?.status ?? "unknown"}</strong><br />Manage changes from your bookings.</span></div><button className="primary-button full-button" onClick={() => go("bookings")}>View my bookings <ArrowRight size={17} /></button><button className="quiet-button" onClick={() => go("home")}>Back to home</button></div>;
}

function BookingsScreen({ bookings, loading, error, tab, setTab, signedIn, busy, go, onCancel, onReschedule }: {
  bookings: Booking[]; loading: boolean; error: string; tab: "upcoming" | "completed" | "cancelled";
  setTab: (tab: "upcoming" | "completed" | "cancelled") => void; signedIn: boolean; busy: boolean;
  go: (screen: Screen) => void; onCancel: (booking: Booking) => void; onReschedule: (booking: Booking) => void;
}) {
  const visibleBookings = bookings.filter((booking) => {
    if (tab === "completed") return booking.status === "completed" || booking.status === "no_show";
    if (tab === "cancelled") return booking.status === "cancelled";
    return ["pending", "confirmed", "rescheduled"].includes(booking.status)
      && Boolean(booking.startsAt && new Date(booking.startsAt) > new Date());
  });
  return <>
    <div className="bookings-tabs"><button className={tab === "upcoming" ? "selected" : ""} onClick={() => setTab("upcoming")}>Upcoming</button><button className={tab === "completed" ? "selected" : ""} onClick={() => setTab("completed")}>Completed</button><button className={tab === "cancelled" ? "selected" : ""} onClick={() => setTab("cancelled")}>Cancelled</button></div>
    {!signedIn && <div className="empty-search"><strong>Sign in to see your bookings</strong><button className="text-link" onClick={() => go("auth")}>Sign in</button></div>}
    {loading && <div className="empty-search" role="status">Loading your bookings…</div>}
    {error && <div className="empty-search" role="alert">{error}</div>}
    {!loading && signedIn && !error && visibleBookings.length === 0 && <div className="empty-search"><CalendarDays size={22} /><strong>No {tab} bookings</strong><span>Your booking history will appear here.</span></div>}
    {visibleBookings.map((booking) => <article className="booking-history-card" key={booking.id}>
      <div className="history-salon"><div className="salon-placeholder history-image-placeholder"><Scissors size={16} /></div><div><strong>{booking.salonName}</strong><span><MapPin size={12} /> {booking.branchName}</span></div><span className="status-pill">{booking.status.replace("_", " ").toUpperCase()}</span></div>
      <div className="history-details"><div><span>SERVICE</span><strong>{booking.services.map(({ name }) => name).join(", ")}</strong></div><div><span>BARBER</span><strong>{booking.barberName ?? "Any available"}</strong></div><div><span>REFERENCE</span><strong>{booking.reference}</strong></div><div><span>DATE & TIME</span><strong>{booking.startsAt ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: booking.branchTimezone }).format(new Date(booking.startsAt)) : "—"}</strong></div></div>
      <div className="history-footer"><strong>{booking.currency} {booking.totalPrice}</strong>{tab === "upcoming" && <><button disabled={busy} onClick={() => onReschedule(booking)}><CalendarDays size={15} /> Reschedule</button><button disabled={busy} onClick={() => onCancel(booking)}><X size={15} /> Cancel</button></>}</div>
    </article>)}
    {tab === "upcoming" && signedIn && <div className="help-card"><div className="help-bubble"><MessageCircle size={19} /></div><div><strong>Plans changed?</strong><span>Use Reschedule or Cancel on your appointment.</span></div></div>}
  </>;
}

function WelcomeScreen({ onSignIn, onCreateAccount, onBrowse }: {
  onSignIn: () => void;
  onCreateAccount: () => void;
  onBrowse: () => void;
}) {
  return <div className="landing-page">
    <section className="landing-hero">
      <div className="landing-hero-copy">
        <span className="landing-eyebrow"><Sparkles size={14} /> GOOD HAIR DAYS START HERE</span>
        <h1>Your next great haircut is <em>closer than you think.</em></h1>
        <p>Discover the right salon, choose a service you love, and book a time that works for you. Your next look, without the back-and-forth.</p>
        <div className="landing-hero-actions">
          <button className="landing-create landing-primary-cta" onClick={onCreateAccount}>Get started <ArrowRight size={17} /></button>
          <button className="landing-secondary-cta" onClick={onBrowse}>Explore salons</button>
        </div>
        <div className="landing-proof"><span className="landing-proof-icon"><Check size={15} /></span><span>Easy booking · Local salons · Your time</span></div>
      </div>
      <div className="landing-art" aria-label="An example TrimTime appointment">
        <div className="landing-art-orbit landing-orbit-one" />
        <div className="landing-art-orbit landing-orbit-two" />
        <span className="landing-art-spark landing-spark-one">✦</span><span className="landing-art-spark landing-spark-two">✳</span>
        <div className="landing-art-brand"><span className="landing-art-mark"><Scissors size={19} /></span><span>THE GOOD HAIR CLUB</span></div>
        <div className="landing-appointment-card">
          <div className="landing-appointment-heading"><span className="landing-appointment-icon"><CalendarDays size={17} /></span><span><small>YOUR NEXT APPOINTMENT</small><strong>Looking sharp is on the calendar.</strong></span></div>
          <div className="landing-appointment-detail"><span className="landing-studio-icon"><Store size={19} /></span><span><small>YOUR LOCAL STUDIO</small><strong>A great cut, close by</strong></span><ChevronRight size={17} /></div>
          <div className="landing-appointment-time"><Clock3 size={15} /><span>Pick a time that works for you</span></div>
        </div>
        <div className="landing-art-note"><span className="landing-note-check"><Check size={13} /></span> A little trim. A lot of confidence.</div>
      </div>
    </section>

    <section className="landing-benefits" id="how-it-works">
      <div className="landing-section-intro"><span className="landing-kicker">YOUR CHAIR IS WAITING</span><h2>Make time for a look you love.</h2><p>All the details, sorted before you step through the door.</p></div>
      <div className="landing-benefit-grid">
        <article className="landing-benefit-card"><span className="landing-benefit-icon benefit-violet"><MapPin size={20} /></span><span className="landing-step">01 / DISCOVER</span><h3>Find your place</h3><p>Explore local salons and the services they do best.</p></article>
        <article className="landing-benefit-card"><span className="landing-benefit-icon benefit-yellow"><Scissors size={20} /></span><span className="landing-step">02 / MAKE IT YOURS</span><h3>Choose your service</h3><p>See the menu, pick your barber, and make it your style.</p></article>
        <article className="landing-benefit-card"><span className="landing-benefit-icon benefit-pink"><CalendarDays size={20} /></span><span className="landing-step">03 / BOOK</span><h3>Own your time</h3><p>Find an available appointment and book in a few taps.</p></article>
      </div>
    </section>

    <section className="landing-owner-banner" id="for-salons">
      <span className="landing-owner-icon"><Store size={22} /></span>
      <div><span className="landing-kicker">FOR THE PEOPLE BEHIND THE CHAIR</span><h2>Great salons deserve to be discovered.</h2><p>Bring your services, schedule, and bookings together in one place.</p></div>
      <button className="landing-owner-button" onClick={onCreateAccount}>Join as a salon owner <ArrowRight size={16} /></button>
    </section>
    <footer className="landing-footer"><span className="landing-footer-brand">Trim<span>Time</span></span><span>Good hair days, right on time.</span><button onClick={onSignIn}>Already have an account? <strong>Sign in</strong></button></footer>
  </div>;
}

function AccountTypeScreen({ onSelect }: {
  onSelect: (role: "customer" | "owner") => void;
}) {
  return <div className="account-type-page">
    <span className="landing-eyebrow"><Sparkles size={14} /> YOUR TRIMTIME STARTS HERE</span>
    <h1 className="flow-title">How will you use TrimTime?</h1>
    <p className="flow-subtitle">Choose the option that best describes you. We’ll tailor your account setup from there.</p>
    <div className="account-type-options">
      <button className="account-type-card" onClick={() => onSelect("customer")}>
        <span className="account-type-icon account-customer-icon"><UserRound size={23} /></span>
        <span className="account-type-copy"><strong>I’m looking for a salon</strong><small>Discover nearby salons and book your next appointment.</small></span>
        <ArrowRight size={19} />
      </button>
      <button className="account-type-card" onClick={() => onSelect("owner")}>
        <span className="account-type-icon account-owner-icon"><Store size={23} /></span>
        <span className="account-type-copy"><strong>I run a salon</strong><small>Showcase your salon, manage services, and handle bookings.</small></span>
        <ArrowRight size={19} />
      </button>
    </div>
    <p className="account-type-note"><ShieldCheck size={15} /> Secure phone verification helps protect your account.</p>
  </div>;
}

function AuthScreen({ role, setRole, intent, onCreateAccount, onSignIn, onAuthenticated }: {
  role: "customer" | "owner";
  setRole: (role: "customer" | "owner") => void;
  intent: "register" | "login";
  onCreateAccount: () => void;
  onSignIn: () => void;
  onAuthenticated: (session: CustomerSession) => void;
}) {
  const [phone, setPhone] = useState("");
  const [phoneDigits, setPhoneDigits] = useState("");
  const [country, setCountry] = useState<CountryCode>(getDefaultPhoneCountry);
  const [countryOpen, setCountryOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState("");
  const countryPickerRef = useRef<HTMLDivElement>(null);
  const [fullName, setFullName] = useState("");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [resendRemaining, setResendRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (resendRemaining <= 0) return;
    const timer = window.setTimeout(() => setResendRemaining((remaining) => Math.max(0, remaining - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendRemaining]);
  const selectedCountry = phoneCountries.find((item) => item.country === country)!;
  const matchingCountries = phoneCountries.filter(({ name, country: code, callingCode }) =>
    `${name} ${code} +${callingCode}`.toLocaleLowerCase().includes(countrySearch.trim().toLocaleLowerCase()));
  const chooseCountry = (nextCountry: CountryCode) => {
    if (nextCountry !== country) {
      setCountry(nextCountry);
      setPhoneDigits("");
      setError("");
    }
    setCountrySearch("");
    setCountryOpen(false);
  };
  useEffect(() => {
    if (!countryOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !countryPickerRef.current?.contains(event.target)) {
        setCountryOpen(false);
        setCountrySearch("");
      }
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [countryOpen]);
  const sendCode = async (phoneToVerify = phone) => {
    const challenge = await apiRequest<{ challengeId: string; resendAfterSeconds: number }>("/auth/otp/request", {
      method: "POST",
      body: JSON.stringify({ phone: phoneToVerify, role, intent }),
    });
    setPhone(phoneToVerify);
    setChallengeId(challenge.challengeId);
    setResendRemaining(challenge.resendAfterSeconds);
  };
  const requestCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (!selectedCountry.numberLengths.includes(phoneDigits.length)) {
      setError(`Enter a mobile number for ${selectedCountry.name} using ${selectedCountry.numberLengths.join(" or ")} digits.`);
      return;
    }
    const parsedPhone = parsePhoneNumberFromString(phoneDigits, country);
    if (!parsedPhone?.isValid()) {
      const lengthError = validatePhoneNumberLength(phoneDigits, country);
      setError(lengthError === "TOO_SHORT"
        ? `This number is too short for ${selectedCountry.name}.`
        : lengthError === "TOO_LONG"
          ? `This number is too long for ${selectedCountry.name}.`
          : `Enter a valid mobile number for ${selectedCountry.name}.`);
      return;
    }
    setBusy(true);
    try {
      await sendCode(parsedPhone.number);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not request a verification code");
    } finally {
      setBusy(false);
    }
  };
  const resendCode = async () => {
    setBusy(true);
    setError("");
    try {
      await sendCode();
      setCode("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not resend the verification code");
    } finally {
      setBusy(false);
    }
  };
  const verifyCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await apiRequest<CustomerSession>("/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ challengeId, phone, role, intent, code, ...(intent === "register" ? { fullName } : {}) }),
      });
      onAuthenticated(session);
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : "Could not verify the code");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <div className="auth-panel">
      <div className="review-icon lilac"><UserRound size={20} /></div>
      <div className="auth-role-toggle" role="group" aria-label="Account type"><button className={role === "customer" ? "selected" : ""} onClick={() => { setRole("customer"); setChallengeId(""); setResendRemaining(0); setError(""); }}>Customer</button><button className={role === "owner" ? "selected" : ""} onClick={() => { setRole("owner"); setChallengeId(""); setResendRemaining(0); setError(""); }}>Salon owner</button></div>
      <h1 className="flow-title">{challengeId ? "Verify your number" : intent === "login" ? `Welcome back, ${role === "owner" ? "owner" : "there"}` : `Create a ${role === "owner" ? "salon owner" : "customer"} account`}</h1>
      <p className="flow-subtitle">{challengeId ? `Enter the verification code sent to ${parsePhoneNumberFromString(phone)?.formatInternational() ?? phone}.${import.meta.env.DEV ? " Local testing code: 11111." : ""}` : role === "owner" ? "Manage your salon, service menu, images, and bookings." : "Use your phone number to securely manage your appointments."}</p>
      {!challengeId ? <form onSubmit={requestCode}>
        {intent === "register" && <label className="auth-field">Full name<input required minLength={1} maxLength={120} value={fullName} onChange={(event) => setFullName(event.target.value)} autoComplete="name" /></label>}
        <div className="auth-field">
          <span id="phone-country-label">Country or region</span>
          <div className="phone-country-picker" ref={countryPickerRef}>
            <button
              id="phone-country"
              type="button"
              className="phone-country-trigger"
              aria-label={`Country or region: ${selectedCountry.name} (+${selectedCountry.callingCode})`}
              aria-haspopup="listbox"
              aria-expanded={countryOpen}
              aria-controls="phone-country-options"
              onClick={() => {
                setCountrySearch("");
                setCountryOpen((isOpen) => !isOpen);
              }}
            >
              <span>{selectedCountry.name} (+{selectedCountry.callingCode})</span>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            {countryOpen && <div className="phone-country-dropdown">
              <div className="phone-country-search-wrap">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search country or calling code"
                  placeholder="Search countries..."
                  autoComplete="off"
                  autoFocus
                  value={countrySearch}
                  onChange={(event) => setCountrySearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setCountryOpen(false);
                      setCountrySearch("");
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      if (matchingCountries[0]) chooseCountry(matchingCountries[0].country);
                    }
                  }}
                />
              </div>
              {matchingCountries.length ? <div id="phone-country-options" className="phone-country-options" role="listbox" aria-label="Countries">
                {matchingCountries.map((item) => (
                  <button
                    key={item.country}
                    type="button"
                    role="option"
                    aria-selected={item.country === country}
                    className={item.country === country ? "selected" : ""}
                    onClick={() => chooseCountry(item.country)}
                  >
                    <span className="phone-country-option-name">{item.name}<small>{item.country}</small></span>
                    <span className="phone-country-option-code">+{item.callingCode}{item.country === country && <Check size={14} aria-hidden="true" />}</span>
                  </button>
                ))}
              </div> : <p className="phone-country-empty" role="status">No countries match your search.</p>}
            </div>}
          </div>
        </div>
        <div className="auth-field">
          <span>Mobile number</span>
          <div className="phone-number-entry">
            <span className="phone-calling-code" aria-label={`Calling code plus ${selectedCountry.callingCode}`}>+{selectedCountry.callingCode}</span>
            <DigitBoxes
              label="Mobile number"
              value={phoneDigits}
              onChange={(value) => { setPhoneDigits(value); setError(""); }}
              expectedLength={selectedCountry.exampleLength}
              maxLength={selectedCountry.maxNumberLength}
              autoComplete="tel-national"
            />
          </div>
          <small className="phone-length-hint">
            Valid local-number lengths for {selectedCountry.name}: {selectedCountry.numberLengths.join(", ")} digits.
          </small>
        </div>
        <button className="primary-button full-button" disabled={busy || !selectedCountry.numberLengths.includes(phoneDigits.length)}>{busy ? "Sending…" : "Send verification code"} <ArrowRight size={17} /></button>
      </form> : <form onSubmit={verifyCode}>
        <div className="auth-field">
          <span>Verification code</span>
          <DigitBoxes
            label="Verification code"
            value={code}
            onChange={setCode}
            expectedLength={6}
            maxLength={6}
            autoComplete="one-time-code"
          />
        </div>
        <button className="primary-button full-button" disabled={busy || code.length < 5}>{busy ? "Verifying…" : "Verify and continue"} <ArrowRight size={17} /></button>
        <button type="button" className="quiet-button" disabled={busy || resendRemaining > 0} onClick={() => { void resendCode(); }}>{resendRemaining > 0 ? `Resend code in ${resendRemaining}s` : "Resend verification code"}</button>
        <button type="button" className="quiet-button" onClick={() => { setChallengeId(""); setCode(""); setResendRemaining(0); }}>Change phone number</button>
      </form>}
      {error && <p className="api-error" role="alert">{error}</p>}
      <button className="quiet-button" onClick={() => { setChallengeId(""); setCode(""); setResendRemaining(0); setError(""); intent === "login" ? onCreateAccount() : onSignIn(); }}>
        {intent === "login" ? "New to TrimTime? Create an account" : "Already have an account? Sign in"}
      </button>
    </div>
  </>;
}

const servicePresets = [
  { name: "Classic haircut", category: "Hair cut", description: "A haircut tailored to your style.", durationMinutes: 30 },
  { name: "Beard trim", category: "Beard", description: "A tidy trim and beard shape.", durationMinutes: 20 },
  { name: "Haircut + beard", category: "Hair cut", description: "A haircut and beard trim together.", durationMinutes: 45 },
  { name: "Hair colour", category: "Colour", description: "Hair colouring service.", durationMinutes: 90 },
  { name: "Hair spa", category: "Spa", description: "A relaxing hair and scalp treatment.", durationMinutes: 60 },
] as const;

function OwnerDashboard({ salons, loading, error, bookings, bookingsLoading, bookingsError, onRefresh, onSalonCreated, onBookingsChanged, onSignOut }: {
  salons: OwnerSalon[];
  loading: boolean;
  error: string;
  bookings: Booking[];
  bookingsLoading: boolean;
  bookingsError: string;
  onRefresh: () => void;
  onSalonCreated: (salon: OwnerSalon) => void;
  onBookingsChanged: (booking: Booking) => void;
  onSignOut: () => void;
}) {
  type OwnerBarber = { id: string; branchId: string; displayName: string; phone: string; serviceIds: string[]; isActive: boolean };
  const [selectedSalonId, setSelectedSalonId] = useState("");
  const [services, setServices] = useState<Array<SalonService & { isActive: boolean }>>([]);
  const [barbers, setBarbers] = useState<OwnerBarber[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [bookingSettingsBusy, setBookingSettingsBusy] = useState(false);
  const [slotIntervalMinutes, setSlotIntervalMinutes] = useState("15");
  const [salonLocationBusy, setSalonLocationBusy] = useState(false);
  const [salonLocationError, setSalonLocationError] = useState("");
  const [salonSetupStep, setSalonSetupStep] = useState<1 | 2 | 3>(1);
  const [openingTime, setOpeningTime] = useState("09:00");
  const [closingTime, setClosingTime] = useState("18:00");
  const [selectedScheduleDays, setSelectedScheduleDays] = useState([1, 2, 3, 4, 5]);
  const [imageBusy, setImageBusy] = useState(false);
  const [dashboardError, setDashboardError] = useState("");
  const [success, setSuccess] = useState("");
  const [salonForm, setSalonForm] = useState({
    name: "", description: "", chairCount: "", branchName: "", phone: "", addressLine1: "",
    locality: "", city: "", region: "", postalCode: "",
    latitude: "", longitude: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    appointmentSlotIntervalMinutes: "15",
  });
  const [schedule, setSchedule] = useState(() => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    .map((label, dayOfWeek) => ({ label, dayOfWeek, isClosed: true, opensAt: "", closesAt: "" })));
  const [serviceForm, setServiceForm] = useState({
    branchId: "", name: "", category: "", description: "",
    price: "", currency: "INR", durationMinutes: "", bufferMinutes: "0",
  });
  const [barberForm, setBarberForm] = useState({ displayName: "", phone: "", serviceIds: [] as string[] });
  const selectedSalon = salons.find(({ id }) => id === selectedSalonId) ?? salons[0];

  useEffect(() => {
    if (!selectedSalon) {
      setServices([]);
      return;
    }
    let active = true;
    setServicesLoading(true);
    setDashboardError("");
    apiRequest<{ services: Array<SalonService & { isActive: boolean }> }>(`/owner/salons/${selectedSalon.id}/services`, {}, true)
      .then(({ services: items }) => { if (active) setServices(items); })
      .catch((cause: unknown) => { if (active) setDashboardError(cause instanceof Error ? cause.message : "Could not load salon services"); })
      .finally(() => { if (active) setServicesLoading(false); });
    return () => { active = false; };
  }, [selectedSalon?.id]);

  useEffect(() => {
    if (!selectedSalon) {
      setBarbers([]);
      return;
    }
    let active = true;
    apiRequest<{ barbers: OwnerBarber[] }>(`/owner/salons/${selectedSalon.id}/barbers`, {}, true)
      .then(({ barbers: items }) => { if (active) setBarbers(items); })
      .catch((cause: unknown) => { if (active) setDashboardError(cause instanceof Error ? cause.message : "Could not load salon staff"); });
    return () => { active = false; };
  }, [selectedSalon?.id]);

  useEffect(() => {
    if (!selectedSalon) return;
    setServiceForm((current) => ({
      ...current,
      branchId: selectedSalon.branches.some(({ id }) => id === current.branchId)
        ? current.branchId
        : selectedSalon.branches[0]?.id ?? "",
    }));
    setSlotIntervalMinutes(String(selectedSalon.branches[0]?.appointmentSlotIntervalMinutes ?? 15));
  }, [selectedSalon?.id, salons]);

  const changeSalonField = (field: keyof typeof salonForm, value: string) => {
    setSalonForm((current) => ({ ...current, [field]: value }));
  };
  const toggleScheduleDaySelection = (dayOfWeek: number) => {
    setSelectedScheduleDays((current) => current.includes(dayOfWeek)
      ? current.filter((day) => day !== dayOfWeek)
      : [...current, dayOfWeek]);
  };
  const applyHoursToDays = (days: number[]) => {
    if (!openingTime || !closingTime || openingTime >= closingTime) {
      setDashboardError("Choose a closing time later than the opening time.");
      return;
    }
    if (!days.length) {
      setDashboardError("Select at least one day to apply these hours.");
      return;
    }
    setSchedule((current) => current.map((day) => days.includes(day.dayOfWeek)
      ? { ...day, isClosed: false, opensAt: openingTime, closesAt: closingTime }
      : day));
    setDashboardError("");
    setSuccess(days.length === weekDays.length ? "Hours applied to every day." : "Hours applied to the selected days.");
  };
  const toggleScheduleDayOpen = (dayOfWeek: number) => {
    const day = schedule.find((item) => item.dayOfWeek === dayOfWeek);
    if (!day) return;
    if (!day.isClosed) {
      setSchedule((current) => current.map((item) => item.dayOfWeek === dayOfWeek ? { ...item, isClosed: true } : item));
      setDashboardError("");
      setSuccess("");
      return;
    }
    const opensAt = day.opensAt || openingTime;
    const closesAt = day.closesAt || closingTime;
    if (!opensAt || !closesAt || opensAt >= closesAt) {
      setDashboardError("Choose a valid opening and closing time before opening this day.");
      return;
    }
    setSchedule((current) => current.map((item) => item.dayOfWeek === dayOfWeek
      ? { ...item, isClosed: false, opensAt, closesAt }
      : item));
    setDashboardError("");
    setSuccess("");
  };
  const useSalonLocation = () => {
    if (!navigator.geolocation) {
      setSalonLocationError("Location is unavailable in this browser. You can enter coordinates manually.");
      return;
    }
    setSalonLocationBusy(true);
    setSalonLocationError("");
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setSalonForm((current) => ({
        ...current,
        latitude: String(coords.latitude),
        longitude: String(coords.longitude),
      }));
      setSalonLocationBusy(false);
    }, () => {
      setSalonLocationError("Could not access location. Check browser permission or enter coordinates manually.");
      setSalonLocationBusy(false);
    }, { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 });
  };
  const changeServiceField = (field: keyof typeof serviceForm, value: string) => {
    setServiceForm((current) => ({ ...current, [field]: value }));
  };

  const createSalon = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormBusy(true);
    setDashboardError("");
    setSuccess("");
    try {
      const hasLatitude = salonForm.latitude.trim().length > 0;
      const hasLongitude = salonForm.longitude.trim().length > 0;
      if (hasLatitude !== hasLongitude) throw new Error("Enter both branch coordinates or leave both blank.");
      const latitude = hasLatitude ? Number(salonForm.latitude) : undefined;
      const longitude = hasLongitude ? Number(salonForm.longitude) : undefined;
      if (latitude !== undefined && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) {
        throw new Error("Enter a valid latitude between -90 and 90.");
      }
      if (longitude !== undefined && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
        throw new Error("Enter a valid longitude between -180 and 180.");
      }
      const openDays = schedule.filter(({ isClosed }) => !isClosed);
      if (!openDays.length) throw new Error("Apply opening hours to at least one day before creating your salon.");
      if (openDays.some(({ opensAt, closesAt }) => !opensAt || !closesAt || opensAt >= closesAt)) {
        throw new Error("Set a valid opening and closing time for every open day.");
      }
      const salon = await apiRequest<OwnerSalon>("/owner/salons", {
        method: "POST",
        body: JSON.stringify({
          name: salonForm.name,
          description: salonForm.description,
          chairCount: Number(salonForm.chairCount),
          branch: {
            name: salonForm.branchName,
            phone: salonForm.phone || null,
            addressLine1: salonForm.addressLine1,
            locality: salonForm.locality,
            city: salonForm.city,
            region: salonForm.region,
            postalCode: salonForm.postalCode,
            timezone: salonForm.timezone,
            appointmentSlotIntervalMinutes: Number(salonForm.appointmentSlotIntervalMinutes),
            ...(latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {}),
            hours: schedule.map(({ dayOfWeek, isClosed, opensAt, closesAt }) => ({
              dayOfWeek,
              isClosed,
              opensAt: isClosed ? null : opensAt,
              closesAt: isClosed ? null : closesAt,
            })),
          },
        }),
      }, true);
      onSalonCreated(salon);
      setSelectedSalonId(salon.id);
      setSuccess(salon.isActive ? "Salon created and available for customer bookings." : "Salon created. It needs administrator approval before customers can discover it.");
      setSalonForm((current) => ({ ...current, name: "", description: "" }));
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not create your salon");
    } finally {
      setFormBusy(false);
    }
  };

  const addService = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedSalon) return;
    setFormBusy(true);
    setDashboardError("");
    setSuccess("");
    try {
      await apiRequest(`/owner/salons/${selectedSalon.id}/services`, {
        method: "POST",
        body: JSON.stringify({
          branchId: serviceForm.branchId,
          name: serviceForm.name,
          category: serviceForm.category,
          description: serviceForm.description,
          price: Number(serviceForm.price),
          currency: serviceForm.currency.toUpperCase(),
          durationMinutes: Number(serviceForm.durationMinutes),
          bufferMinutes: Number(serviceForm.bufferMinutes),
        }),
      }, true);
      const result = await apiRequest<{ services: Array<SalonService & { isActive: boolean }> }>(
        `/owner/salons/${selectedSalon.id}/services`, {}, true,
      );
      setServices(result.services);
      setSuccess("Service added to your menu.");
      setServiceForm((current) => ({ ...current, name: "", category: "", description: "", price: "", durationMinutes: "" }));
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not add this service");
    } finally {
      setFormBusy(false);
    }
  };

  const saveBookingSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const branch = selectedSalon?.branches[0];
    if (!selectedSalon || !branch) return;
    setBookingSettingsBusy(true);
    setDashboardError("");
    setSuccess("");
    try {
      await apiRequest(`/owner/salons/${selectedSalon.id}/branches/${branch.id}/booking-settings`, {
        method: "PATCH",
        body: JSON.stringify({ appointmentSlotIntervalMinutes: Number(slotIntervalMinutes) }),
      }, true);
      onRefresh();
      setSuccess("Appointment slot interval updated. New availability uses this schedule.");
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not save booking settings");
    } finally {
      setBookingSettingsBusy(false);
    }
  };

  const uploadImage = async (file: File | undefined) => {
    if (!file || !selectedSalon) return;
    setImageBusy(true);
    setDashboardError("");
    setSuccess("");
    try {
      const updated = await apiRequest<{ imageUrl: string }>(`/owner/salons/${selectedSalon.id}/image`, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      }, true);
      onRefresh();
      setSuccess(`Salon image uploaded: ${updated.imageUrl}`);
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not upload this image");
    } finally {
      setImageBusy(false);
    }
  };

  const addBarber = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedSalon || !selectedSalon.branches[0]) return;
    setFormBusy(true);
    setDashboardError("");
    setSuccess("");
    try {
      const barber = await apiRequest<OwnerBarber>(`/owner/salons/${selectedSalon.id}/barbers`, {
        method: "POST",
        body: JSON.stringify({
          branchId: selectedSalon.branches[0].id,
          displayName: barberForm.displayName,
          phone: barberForm.phone,
          serviceIds: barberForm.serviceIds,
        }),
      }, true);
      setBarbers((current) => [...current, barber]);
      setBarberForm({ displayName: "", phone: "", serviceIds: [] });
      setSuccess("Barber added. Their availability follows the salon opening hours.");
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not add this barber");
    } finally {
      setFormBusy(false);
    }
  };

  const updateBooking = async (booking: Booking, action: "confirm" | "cancel") => {
    setDashboardError("");
    try {
      const updated = await apiRequest<Booking>(`/owner/bookings/${booking.id}/${action}`, {
        method: "POST",
        body: action === "cancel" ? JSON.stringify({ reason: "Cancelled by salon" }) : JSON.stringify({}),
      }, true);
      onBookingsChanged(updated);
    } catch (cause) {
      setDashboardError(cause instanceof Error ? cause.message : "Could not update this booking");
    }
  };

  return <>
    <div className="owner-heading"><div><p className="eyebrow">SALON MANAGEMENT</p><h1 className="flow-title">Your business</h1></div><button className="icon-button" aria-label="Refresh owner dashboard" onClick={onRefresh}><ArrowRight size={17} /></button></div>
    <p className="flow-subtitle">Create your salon listing, manage your menu and handle customer appointments.</p>
    {dashboardError && <p className="api-error" role="alert">{dashboardError}</p>}
    {error && <p className="api-error" role="alert">{error}</p>}
    {success && <p className="owner-success" role="status">{success}</p>}

    {loading && <div className="empty-search" role="status">Loading your salons…</div>}
    {salons.length > 0 && <section className="owner-section">
      <label className="auth-field">Select salon<select value={selectedSalon?.id ?? ""} onChange={(event) => setSelectedSalonId(event.target.value)}>{salons.map((salon) => <option key={salon.id} value={salon.id}>{salon.name} · {salon.verificationStatus}</option>)}</select></label>
      {selectedSalon && <div className="owner-salon-summary">
        <div className="owner-profile-photo">
          {selectedSalon.imageUrl ? <img src={getAssetUrl(selectedSalon.imageUrl)!} alt={`${selectedSalon.name} cover`} /> : <div className="salon-placeholder owner-cover-placeholder"><Scissors size={25} /></div>}
          <label className="owner-photo-upload" aria-label={imageBusy ? "Uploading shop photo" : "Add shop photo"}>
            <Upload size={13} /> {imageBusy ? "Uploading…" : selectedSalon.imageUrl ? "Change photo" : "Add photo"}
            <input aria-label="Upload salon profile photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={imageBusy} onChange={(event) => { void uploadImage(event.target.files?.[0]); event.currentTarget.value = ""; }} />
          </label>
          <span className="owner-photo-help">JPEG, PNG or WebP · 5 MB max</span>
        </div>
        <div><span className="owner-profile-label">SALON PROFILE</span><strong>{selectedSalon.name}</strong><span>{selectedSalon.branches.map(({ city }) => city).join(", ")}</span><small>{selectedSalon.verificationStatus}{selectedSalon.isActive ? " · accepting customers" : " · awaiting approval"}</small></div>
      </div>}
      {selectedSalon?.branches[0] && <form className="owner-form booking-settings-form" onSubmit={(event) => void saveBookingSettings(event)}>
        <div className="owner-section-heading"><Clock3 size={18} /><h2>Appointment timing</h2></div>
        <p className="owner-muted">Choose the stable slot grid for {selectedSalon.branches[0].name}. The default is 15 minutes; 30-minute and custom intervals are supported.</p>
        <label className="auth-field">Appointment slot interval (minutes)<input required type="number" min="5" max="60" step="1" value={slotIntervalMinutes} onChange={(event) => setSlotIntervalMinutes(event.target.value)} /></label>
        <button className="primary-button full-button" disabled={bookingSettingsBusy || !/^\d+$/.test(slotIntervalMinutes) || Number(slotIntervalMinutes) < 5 || Number(slotIntervalMinutes) > 60}>{bookingSettingsBusy ? "Saving…" : "Save appointment timing"} <Check size={17} /></button>
      </form>}
    </section>}

    {!salons.length && !loading && <section className="owner-section">
      <div className="owner-section-heading"><Store size={18} /><h2>Add your salon</h2></div>
      <form className="owner-form salon-setup-form" onSubmit={(event) => {
        if (salonSetupStep < 3) {
          event.preventDefault();
          setSalonSetupStep(salonSetupStep === 1 ? 2 : 3);
          setDashboardError("");
          setSuccess("");
          return;
        }
        void createSalon(event);
      }}>
        <div className="salon-setup-progress" aria-label={`Step ${salonSetupStep} of 3`}>
          <div className="salon-setup-progress-label"><span>STEP 0{salonSetupStep} OF 03</span><strong>{["Salon details", "Location", "Hours & appointments"][salonSetupStep - 1]}</strong></div>
          <div className="salon-setup-progress-track"><span style={{ width: `${salonSetupStep / 3 * 100}%` }} /></div>
          <div className="salon-setup-step-names"><span className={salonSetupStep === 1 ? "active" : ""}>Details</span><span className={salonSetupStep === 2 ? "active" : ""}>Location</span><span className={salonSetupStep === 3 ? "active" : ""}>Hours</span></div>
        </div>

        {salonSetupStep === 1 && <div className="salon-setup-fields">
          <p className="owner-muted">Start with the basics. You can update these details later.</p>
          <label className="auth-field">Salon name<input required minLength={2} maxLength={160} value={salonForm.name} onChange={(event) => changeSalonField("name", event.target.value)} placeholder="e.g. TrimTime Studio" /></label>
          <label className="auth-field">About your salon <span className="optional-label">Optional</span><textarea maxLength={4000} value={salonForm.description} onChange={(event) => changeSalonField("description", event.target.value)} placeholder="What makes your salon special?" /></label>
          <label className="auth-field">Number of service chairs<input required type="number" min="1" max="100" step="1" value={salonForm.chairCount} onChange={(event) => changeSalonField("chairCount", event.target.value)} placeholder="e.g. 4" /></label>
        </div>}

        {salonSetupStep === 2 && <div className="salon-setup-fields">
          <p className="owner-muted">Add your first branch so customers can find and visit you.</p>
          <label className="auth-field">Branch name<input required value={salonForm.branchName} onChange={(event) => changeSalonField("branchName", event.target.value)} placeholder="e.g. City Centre" /></label>
          <label className="auth-field">Branch phone <span className="optional-label">Optional</span><input type="tel" placeholder="+919876543210" value={salonForm.phone} onChange={(event) => changeSalonField("phone", event.target.value)} /></label>
          <label className="auth-field">Street address<input required value={salonForm.addressLine1} onChange={(event) => changeSalonField("addressLine1", event.target.value)} placeholder="Building and street" /></label>
          <div className="owner-form-grid"><label className="auth-field">Locality<input required value={salonForm.locality} onChange={(event) => changeSalonField("locality", event.target.value)} /></label><label className="auth-field">City<input required value={salonForm.city} onChange={(event) => changeSalonField("city", event.target.value)} /></label></div>
          <div className="owner-form-grid"><label className="auth-field">Region / state<input required value={salonForm.region} onChange={(event) => changeSalonField("region", event.target.value)} /></label><label className="auth-field">Postal code<input required value={salonForm.postalCode} onChange={(event) => changeSalonField("postalCode", event.target.value)} /></label></div>
          <label className="auth-field">Time zone<input required value={salonForm.timezone} onChange={(event) => changeSalonField("timezone", event.target.value)} placeholder="Asia/Kolkata" /><small>Pre-filled from your device; used for appointment times.</small></label>
          <button type="button" className="location-picker-button" disabled={salonLocationBusy} onClick={useSalonLocation}><MapPin size={16} /> {salonLocationBusy ? "Getting location…" : "Use my current location"} <span>Optional</span></button>
          {salonLocationError && <p className="api-error" role="alert">{salonLocationError}</p>}
          <details className="salon-advanced-fields"><summary>Add exact map coordinates <span>Optional</span></summary>
            <p className="owner-muted">Only needed if you want to pin the salon precisely on the map.</p>
            <div className="owner-form-grid"><label className="auth-field">Latitude<input type="number" min="-90" max="90" step="any" value={salonForm.latitude} onChange={(event) => changeSalonField("latitude", event.target.value)} placeholder="e.g. 12.9716" /></label><label className="auth-field">Longitude<input type="number" min="-180" max="180" step="any" value={salonForm.longitude} onChange={(event) => changeSalonField("longitude", event.target.value)} placeholder="e.g. 77.5946" /></label></div>
          </details>
        </div>}

        {salonSetupStep === 3 && <div className="salon-setup-fields">
          <p className="owner-muted">Set your usual hours once, then apply them to the days you’re open.</p>
          <label className="auth-field">Appointment slot interval<input required type="number" min="5" max="60" step="1" value={salonForm.appointmentSlotIntervalMinutes} onChange={(event) => changeSalonField("appointmentSlotIntervalMinutes", event.target.value)} /><small>How often customers can book a start time. Most salons choose 15 or 30 minutes.</small></label>
          <div className="salon-hours-setup">
            <div className="salon-hours-setup-heading"><div><strong>Opening hours</strong><span>Choose a time range, then apply it to days.</span></div><Clock3 size={19} /></div>
            <div className="salon-shared-hours">
              <label className="auth-field">Opens at<input aria-label="Opening time to apply" type="time" value={openingTime} onChange={(event) => setOpeningTime(event.target.value)} /></label>
              <label className="auth-field">Closes at<input aria-label="Closing time to apply" type="time" value={closingTime} onChange={(event) => setClosingTime(event.target.value)} /></label>
            </div>
            <div className="salon-day-picker-heading"><strong>Choose days</strong><span>{selectedScheduleDays.length} selected</span></div>
            <div className="salon-day-picker" aria-label="Days to apply opening hours">
              {schedule.map((day) => <button key={day.dayOfWeek} type="button" aria-pressed={selectedScheduleDays.includes(day.dayOfWeek)} className={selectedScheduleDays.includes(day.dayOfWeek) ? "selected" : ""} onClick={() => toggleScheduleDaySelection(day.dayOfWeek)}>{day.label.slice(0, 3)}</button>)}
            </div>
            <div className="salon-hours-actions">
              <button type="button" className="salon-apply-selected" disabled={!selectedScheduleDays.length} onClick={() => applyHoursToDays(selectedScheduleDays)}>Apply to selected days</button>
              <button type="button" className="salon-apply-all" onClick={() => applyHoursToDays(weekDays.map((_, day) => day))}>Apply to all days</button>
            </div>
            <div className="salon-hours-summary">
              {schedule.map((day) => <div className="salon-hours-summary-row" key={day.dayOfWeek}>
                <strong>{day.label}</strong>
                <span className={day.isClosed ? "closed" : ""}>{day.isClosed ? "Closed" : day.opensAt && day.closesAt ? `${openingTimeLabel(day.opensAt)} – ${openingTimeLabel(day.closesAt)}` : "Set hours"}</span>
                <button type="button" aria-label={day.isClosed ? `Open ${day.label}` : `Close ${day.label}`} onClick={() => toggleScheduleDayOpen(day.dayOfWeek)}>{day.isClosed ? "Open" : "Mark closed"}</button>
              </div>)}
            </div>
          </div>
        </div>}

        <div className="salon-setup-actions">
          {salonSetupStep > 1 && <button type="button" className="salon-setup-back" onClick={() => { setSalonSetupStep(salonSetupStep === 3 ? 2 : 1); setDashboardError(""); setSuccess(""); }}><ArrowLeft size={16} /> Back</button>}
          <button className="primary-button full-button" disabled={formBusy}>{formBusy ? "Creating…" : salonSetupStep === 3 ? "Create salon listing" : "Continue"} <ArrowRight size={17} /></button>
        </div>
      </form>
    </section>}

    {selectedSalon && <section className="owner-section">
      <div className="owner-section-heading"><Scissors size={18} /><h2>Add a service</h2></div>
      <form className="owner-form service-form" onSubmit={(event) => void addService(event)}>
        {selectedSalon.branches.length > 1 && <label className="auth-field">Branch<select required value={serviceForm.branchId} onChange={(event) => changeServiceField("branchId", event.target.value)}>{selectedSalon.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} · {branch.city}</option>)}</select></label>}
        <div className="service-presets">
          <strong>Start with a popular service</strong>
          <span>Pick a starting point, then set your price.</span>
          <div className="service-preset-list">
            {servicePresets.map((preset) => <button key={preset.name} type="button" disabled={formBusy} onClick={() => setServiceForm((current) => ({
              ...current,
              name: preset.name,
              category: preset.category,
              description: preset.description,
              durationMinutes: String(preset.durationMinutes),
            }))}>{preset.name}</button>)}
          </div>
        </div>
        <label className="auth-field">Service name<input required minLength={2} maxLength={120} value={serviceForm.name} onChange={(event) => changeServiceField("name", event.target.value)} placeholder="e.g. Classic haircut" /></label>
        <label className="auth-field">Category<input required list="service-category-options" maxLength={100} value={serviceForm.category} onChange={(event) => changeServiceField("category", event.target.value)} placeholder="Choose or type a category" /><datalist id="service-category-options"><option value="Hair cut" /><option value="Beard" /><option value="Colour" /><option value="Spa" /></datalist></label>
        <label className="auth-field">Price<input required type="number" min="0" max="1000000" step="0.01" value={serviceForm.price} onChange={(event) => changeServiceField("price", event.target.value)} placeholder="e.g. 500" /></label>
        <label className="auth-field">Duration (minutes)<input required type="number" min="5" max="480" step="1" value={serviceForm.durationMinutes} onChange={(event) => changeServiceField("durationMinutes", event.target.value)} placeholder="Choose a template or enter minutes" /></label>
        <details className="service-advanced-fields">
          <summary>Optional details</summary>
          <label className="auth-field">Currency code<input required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" value={serviceForm.currency} onChange={(event) => changeServiceField("currency", event.target.value.toUpperCase())} /><small>INR by default. Change only if needed.</small></label>
          <label className="auth-field">Description<textarea maxLength={1000} value={serviceForm.description} onChange={(event) => changeServiceField("description", event.target.value)} placeholder="Describe what the service includes" /></label>
          <label className="auth-field">Buffer time (minutes)<input required type="number" min="0" max="120" step="1" value={serviceForm.bufferMinutes} onChange={(event) => changeServiceField("bufferMinutes", event.target.value)} /><small>Extra time reserved after the service. Zero by default.</small></label>
        </details>
        <button className="primary-button full-button" disabled={formBusy || !serviceForm.branchId}>{formBusy ? "Saving…" : "Add service to menu"} <Plus size={17} /></button>
      </form>
      <div className="owner-service-list">
        {servicesLoading && <div className="empty-search" role="status">Loading services…</div>}
        {services.map((service) => <div className="owner-service-row" key={service.id}><div><strong>{service.name}</strong><span>{service.category} · {service.durationMinutes} min</span></div><b>{service.currency} {service.price}</b></div>)}
        {!servicesLoading && !services.length && <p className="owner-muted">Your menu is empty. Add your first service above.</p>}
      </div>
    </section>}

    {selectedSalon && <section className="owner-section">
      <div className="owner-section-heading"><UsersRound size={18} /><h2>Add a barber</h2></div>
      <p className="owner-muted">Barbers follow this salon’s opening hours, so you only need to add their details and services.</p>
      <form className="owner-form" onSubmit={(event) => void addBarber(event)}>
        <label className="auth-field">Barber name<input required minLength={1} maxLength={120} value={barberForm.displayName} onChange={(event) => setBarberForm((current) => ({ ...current, displayName: event.target.value }))} /></label>
        <label className="auth-field">Barber phone (with country code)<input required type="tel" placeholder="+919876543210" pattern="\+[1-9][0-9]{7,14}" value={barberForm.phone} onChange={(event) => setBarberForm((current) => ({ ...current, phone: event.target.value }))} /><small>Required to create the barber’s staff account.</small></label>
        <div className="owner-service-select">
          <strong>Services this barber can perform</strong>
          <span>Select at least one service.</span>
          <div className="barber-service-options">
            {services.map((service) => {
              const selected = barberForm.serviceIds.includes(service.id);
              return <button key={service.id} type="button" className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => setBarberForm((current) => ({
                ...current,
                serviceIds: selected ? current.serviceIds.filter((id) => id !== service.id) : [...current.serviceIds, service.id],
              }))}>{service.name}</button>;
            })}
          </div>
          {!services.length && <span>{servicesLoading ? "Loading services…" : "Add a service before adding a barber."}</span>}
        </div>
        <div className="barber-hours-note"><Clock3 size={17} /><span><strong>Uses salon opening hours</strong><small>To change barber availability, update the salon’s opening hours.</small></span></div>
        <button className="primary-button full-button" disabled={formBusy || servicesLoading || !services.length || !barberForm.serviceIds.length || !selectedSalon.branches[0]}>{formBusy ? "Saving…" : "Add barber"} <Plus size={17} /></button>
      </form>
      <div className="owner-service-list">{barbers.map((barber) => <div className="owner-service-row" key={barber.id}><div><strong>{barber.displayName}</strong><span>{barber.phone} · {barber.serviceIds.length} service skills</span></div><b>{barber.isActive ? "Active" : "Inactive"}</b></div>)}</div>
    </section>}

    <section className="owner-section">
      <div className="owner-section-heading"><CalendarDays size={18} /><h2>Customer bookings</h2><button className="text-link" onClick={onRefresh}>Refresh</button></div>
      {bookingsLoading && <div className="empty-search" role="status">Loading bookings…</div>}
      {bookingsError && <p className="api-error" role="alert">{bookingsError}</p>}
      {!bookingsLoading && bookings.length === 0 && <p className="owner-muted">No customer bookings yet.</p>}
      {bookings.map((booking) => <article className="owner-booking" key={booking.id}>
        <div><strong>{booking.salonName}</strong><span>{booking.services.map(({ name }) => name).join(", ")}</span><span>{booking.startsAt ? new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: booking.branchTimezone }).format(new Date(booking.startsAt)) : "No scheduled time"} · {booking.status}</span></div>
        {booking.status === "pending" && <button className="owner-action" onClick={() => void updateBooking(booking, "confirm")}>Confirm</button>}
        {["pending", "confirmed", "rescheduled"].includes(booking.status) && <button className="owner-action cancel" onClick={() => void updateBooking(booking, "cancel")}>Cancel</button>}
      </article>)}
    </section>
    <div className="profile-signout"><button onClick={onSignOut}><X size={15} /> Sign out</button><span>TrimTime</span></div>
  </>;
}

function ProfileScreen({ user, onSignOut }: { user: CustomerSession["user"] | null; onSignOut: () => void }) {
  if (user?.role === "owner") {
    return <div className="profile-hero"><div className="profile-avatar profile-avatar-placeholder"><Store size={30} /></div><div><h1>{user.displayName}</h1><p>{user.phone}</p><span className="member-tag"><ShieldCheck size={12} /> SALON OWNER ACCOUNT</span><button className="text-link" onClick={() => window.location.assign("/")}>Open owner dashboard</button></div><button onClick={onSignOut}>Sign out</button></div>;
  }
  return <>
    <div className="profile-hero"><div className="profile-avatar profile-avatar-placeholder"><UserRound size={30} /></div><div><h1>{user?.displayName ?? "Customer"}</h1><p>{user?.phone ?? ""}</p><span className="member-tag"><ShieldCheck size={12} /> CUSTOMER ACCOUNT</span></div></div>
    <div className="profile-section-label">YOUR ACCOUNT</div>
    <div className="help-card"><div className="help-bubble"><CircleHelp size={19} /></div><div><strong>Profile & account</strong><span>Your sign-in details are managed securely by TrimTime.</span></div></div>
    <div className="profile-signout"><button onClick={onSignOut}><X size={15} /> Sign out</button><span>TrimTime</span></div>
  </>;
}

export default App;
