import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatLocationLabel,
  forwardGeocode,
  readDeviceLocation,
  reverseGeocode
} from "./location.js";
import {
  clearCustomerLocation,
  saveCustomerLocation,
} from "./customerLocation.js";

const denied = "Location is off. Allow it in your browser settings, or search by area or PIN.";
const unavailable = "Location isn't available here. Search by area or PIN, or choose a point on the map.";
const retry = "We couldn't find your location. Tap the location button to retry, or search by area or PIN.";
const geoapifyKey = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

export default function useMapLocation({ userId, mapOpen, setSort }) {
  const storageKey = `trimtime.mapPromptSeen.${userId}`;
  const seen = useRef(null);
  const requestId = useRef(0);
  const geocodeRequest = useRef(null);
  const geocodeTimer = useRef(null);
  const [origin, setOrigin] = useState(null);
  const [originSource, setOriginSource] = useState("");
  const [locationLabel, setLocationLabel] = useState("");
  const [locationAccuracy, setLocationAccuracy] = useState(null);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [selectingOrigin, setSelectingOrigin] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [highlight, setHighlight] = useState(false);
  const [guidance, setGuidance] = useState("");
  const [announcement, setAnnouncement] = useState("");

  const remember = useCallback(() => {
    seen.current = storageKey;
    try { localStorage.setItem(storageKey, "1"); }
    catch { /* Private browsing may only allow in-memory state. */ }
  }, [storageKey]);

  const stopLocationRequest = useCallback(() => {
    // Geolocation callbacks cannot be aborted. Ignore late results after a manual choice.
    requestId.current += 1;
    window.clearTimeout(geocodeTimer.current);
    geocodeRequest.current?.abort();
    geocodeRequest.current = null;
    setSearchingLocation(false);
    setHighlight(false);
    setGuidance("");
    setAnnouncement("");
  }, []);

  const acceptLocation = useCallback((point, label, accuracy = null, delay = 0, source = "map") => {
    const id = requestId.current;
    setOrigin({ latitude: point.latitude, longitude: point.longitude });
    saveCustomerLocation(userId, point);
    setOriginSource(source);
    setLocationAccuracy(accuracy);
    setLocationLabel(label);
    setSort("nearest");
    setSelectingOrigin(false);
    setGuidance("");
    setAnnouncement(accuracy === null
      ? "Location selected. Distances are straight-line, not travel time."
      : `Current location found${accuracy > 0 ? `, accuracy about ${Math.round(accuracy)} metres` : ""}. Distances are straight-line, not travel time.`);
    if (!geoapifyKey) {
      setGuidance("Address lookup is not configured. Nearby salon results still work; search by area or PIN for a named location.");
      return;
    }
    const controller = new AbortController();
    geocodeRequest.current = controller;
    geocodeTimer.current = window.setTimeout(async () => {
      try {
        const address = await reverseGeocode(point, geoapifyKey, controller.signal);
        if (id !== requestId.current || controller.signal.aborted) return;
        const formatted = formatLocationLabel(address);
        if (formatted) setLocationLabel(formatted);
        saveCustomerLocation(userId, { ...address, ...point });
      } catch (error) {
        if (id === requestId.current && !controller.signal.aborted) {
          const reason = error instanceof Error ? error.message : "Address lookup is unavailable.";
          setGuidance(`${reason} Nearby results and straight-line distances still work.`);
        }
      }
    }, delay);
  }, [setSort, userId]);

  const requestCurrentLocation = useCallback(({ remindOnFailure = false } = {}) => {
    remember();
    stopLocationRequest();
    const id = requestId.current;
    setAnnouncement("Finding your location…");
    function fail(error) {
      if (id !== requestId.current) return;
      setAnnouncement("");
      setGuidance(error?.code === 1 ? denied : error?.code === 2 ? unavailable : retry);
      setHighlight(remindOnFailure);
    }
    readDeviceLocation(navigator.geolocation).then((point) => {
      if (id !== requestId.current) return;
      acceptLocation(point, "Current location", point.accuracy, 0, "device");
      if (point.accuracy !== null && point.accuracy > 1000) {
        setGuidance("Your device location is approximate. Choose a point on the map or search by area for a closer result.");
      }
    }).catch(fail);
  }, [acceptLocation, remember, stopLocationRequest]);

  useEffect(() => {
    if (!mapOpen || origin || selectingOrigin) return;
    const id = requestId.current;
    async function checkPermission() {
      let permission;
      try {
        permission = await navigator.permissions?.query({ name: "geolocation" });
      } catch { /* Unsupported permission queries require an explicit tap. */ }
      if (id !== requestId.current) return;
      let returning = seen.current === storageKey;
      try { returning ||= localStorage.getItem(storageKey) === "1"; }
      catch { /* Use the in-memory choice. */ }
      if (!navigator.geolocation || permission?.state === "denied") {
        remember();
        setGuidance(navigator.geolocation ? denied : unavailable);
      } else if (!returning) {
        remember();
        setPromptOpen(true);
      } else if (permission?.state === "granted") {
        setGuidance("Tap Use current location to refresh your location.");
        setHighlight(true);
      }
      setHighlight(returning);
    }
    checkPermission();
    return () => {
      requestId.current += 1;
      setPromptOpen(false);
      setHighlight(false);
    };
  }, [mapOpen, origin, selectingOrigin, remember, requestCurrentLocation, storageKey]);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(false), 4000);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  function toggleMapPick() {
    stopLocationRequest();
    remember();
    setSelectingOrigin(!selectingOrigin);
    if (!selectingOrigin) setAnnouncement("Select a point on the map to set a manual location.");
  }

  function chooseMapLocation(point) {
    stopLocationRequest();
    acceptLocation(point, "Selected map point", null, 600, "map");
  }

  const searchLocation = useCallback(async (query) => {
    const search = String(query || "").trim();
    if (!search) {
      setGuidance("Enter an area, city, or PIN code to search.");
      return false;
    }
    stopLocationRequest();
    if (!geoapifyKey) {
      setGuidance("Address lookup is not configured. Salon search by area or PIN still works; select a map point for distances.");
      return true;
    }
    const id = requestId.current;
    const controller = new AbortController();
    geocodeRequest.current = controller;
    setSearchingLocation(true);
    setAnnouncement("Finding the selected area…");
    try {
      const place = await forwardGeocode(search, geoapifyKey, controller.signal);
      if (id !== requestId.current || controller.signal.aborted) return false;
      setOrigin({ latitude: place.latitude, longitude: place.longitude });
      setOriginSource("search");
      saveCustomerLocation(userId, place);
      setLocationAccuracy(null);
      setLocationLabel(formatLocationLabel(place) || place.formatted || search);
      setSort("nearest");
      setSelectingOrigin(false);
      setGuidance("");
      setAnnouncement("Search area selected. Distances are straight-line, not travel time.");
      return true;
    } catch (error) {
      if (id === requestId.current && !controller.signal.aborted) {
        const reason = error instanceof Error ? error.message : "Area lookup failed.";
        setGuidance(`${reason} Search results still use the text entered; choose a point on the map for coordinate-based distances.`);
        setAnnouncement("");
      }
      return false;
    } finally {
      if (id === requestId.current) setSearchingLocation(false);
    }
  }, [setSort, stopLocationRequest, userId]);

  const clearOrigin = useCallback(() => {
    stopLocationRequest();
    setOrigin(null);
    clearCustomerLocation(userId);
    setOriginSource("");
    setLocationLabel("");
    setLocationAccuracy(null);
    setSort("name");
  }, [setSort, stopLocationRequest, userId]);

  return {
    origin, originSource, locationLabel, locationAccuracy, searchingLocation, selectingOrigin, promptOpen,
    highlight: highlight && !origin, guidance, announcement,
    dismissPrompt: () => setPromptOpen(false), requestCurrentLocation, stopLocationRequest, clearOrigin,
    toggleMapPick, chooseMapLocation, searchLocation
  };
}
