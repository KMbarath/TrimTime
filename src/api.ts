const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:3002/api/v1").replace(/\/$/, "");
const API_ORIGIN = new URL(API_BASE_URL).origin;
const ACCESS_TOKEN_KEY = "trimtime.accessToken";
const REFRESH_TOKEN_KEY = "trimtime.refreshToken";
const USER_KEY = "trimtime.user";

interface ApiEnvelope<T> {
  success: boolean;
  message: string;
  data: T;
  error?: { code: string };
}

export interface SalonBranch {
  id: string;
  name: string;
  addressLine1: string;
  locality: string;
  city: string;
  region: string;
  postalCode: string;
  timezone: string;
  phone?: string | null;
  latitude: number | null;
  longitude: number | null;
  distanceMeters: number | null;
  openingHours?: Array<{
    dayOfWeek: number;
    isClosed: boolean;
    opensAt: string | null;
    closesAt: string | null;
  }>;
}

export interface Salon {
  id: string;
  name: string;
  slug: string;
  description: string;
  imageUrl: string | null;
  rating: number;
  reviewCount: number;
  branches: SalonBranch[];
}

export interface OwnerSalon extends Omit<Salon, "branches"> {
  branches: Array<Pick<SalonBranch, "id" | "name" | "addressLine1" | "locality" | "city" | "timezone" | "latitude" | "longitude"> & {
    appointmentSlotIntervalMinutes: number;
  }>;
  verificationStatus: string;
  isActive: boolean;
}

export interface SalonService {
  id: string;
  branchId: string;
  branchName: string;
  name: string;
  category: string;
  description: string;
  price: number;
  currency: string;
  durationMinutes: number;
  bufferMinutes: number;
}

export interface AvailabilitySlot {
  barberId: string;
  barberName: string;
  startsAt: string;
  endsAt: string;
}

export interface Booking {
  id: string;
  reference: string;
  status: string;
  salonId: string;
  salonName: string;
  salonSlug: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  barberId: string | null;
  barberName: string | null;
  chairId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  totalPrice: number;
  currency: string;
  totalDurationMinutes: number;
  cancellationReason: string | null;
  createdAt: string;
  services: Array<{
    id: string | null;
    name: string;
    category: string;
    description: string;
    price: number;
    durationMinutes: number;
    bufferMinutes: number;
  }>;
}

export interface CustomerSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; phone: string; displayName: string; role: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function getAssetUrl(path: string | null | undefined) {
  return path ? new URL(path, API_ORIGIN).toString() : null;
}

function getStoredToken(key: string) {
  return sessionStorage.getItem(key);
}

export function storeSession(session: CustomerSession) {
  sessionStorage.setItem(ACCESS_TOKEN_KEY, session.accessToken);
  sessionStorage.setItem(REFRESH_TOKEN_KEY, session.refreshToken);
  sessionStorage.setItem(USER_KEY, JSON.stringify(session.user));
}

export function clearSession() {
  sessionStorage.removeItem(ACCESS_TOKEN_KEY);
  sessionStorage.removeItem(REFRESH_TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export function getStoredUser() {
  const value = sessionStorage.getItem(USER_KEY);
  if (!value) return null;
  try {
    const user = JSON.parse(value) as Partial<CustomerSession["user"]> | null;
    if (
      !user
      || typeof user.id !== "string"
      || typeof user.phone !== "string"
      || typeof user.displayName !== "string"
      || typeof user.role !== "string"
    ) {
      clearSession();
      return null;
    }
    return {
      id: user.id,
      phone: user.phone,
      displayName: user.displayName,
      role: user.role,
    };
  } catch {
    clearSession();
    return null;
  }
}

async function send<T>(path: string, init: RequestInit, token?: string | null) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  const envelope = await response.json() as ApiEnvelope<T>;
  if (!response.ok || !envelope.success) {
    throw new ApiError(response.status, envelope.error?.code ?? "REQUEST_FAILED", envelope.message ?? "The request could not be completed");
  }
  return envelope.data;
}

function notifySessionExpired() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("trimtime:session-expired"));
  }
}

async function performSessionRefresh() {
  const refreshToken = getStoredToken(REFRESH_TOKEN_KEY);
  if (!refreshToken) {
    clearSession();
    notifySessionExpired();
    return null;
  }
  try {
    const session = await send<CustomerSession>("/auth/refresh", {
      method: "POST",
      body: JSON.stringify({ refreshToken }),
    });
    storeSession(session);
    return session.accessToken;
  } catch (error) {
    if (error instanceof ApiError && [400, 401, 403].includes(error.status)) {
      clearSession();
      notifySessionExpired();
      return null;
    }
    throw error;
  }
}

let refreshPromise: Promise<string | null> | null = null;

function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = performSessionRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

export async function restoreSession(): Promise<CustomerSession["user"] | null> {
  const storedUser = getStoredUser();
  if (!storedUser) {
    clearSession();
    return null;
  }
  if (!getStoredToken(ACCESS_TOKEN_KEY) && !(await refreshSession())) return null;

  try {
    const profile = await apiRequest<Pick<CustomerSession["user"], "id" | "phone" | "displayName" | "role">>(
      "/me",
      {},
      true,
    );
    sessionStorage.setItem(USER_KEY, JSON.stringify(profile));
    return profile;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      clearSession();
      notifySessionExpired();
      return null;
    }
    throw error;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}, authenticated = false): Promise<T> {
  const accessToken = authenticated ? getStoredToken(ACCESS_TOKEN_KEY) : null;
  try {
    return await send<T>(path, init, accessToken);
  } catch (error) {
    if (authenticated && error instanceof ApiError && error.status === 401) {
      const refreshedToken = await refreshSession();
      if (refreshedToken) return send<T>(path, init, refreshedToken);
    }
    throw error;
  }
}
