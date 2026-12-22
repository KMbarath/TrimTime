import { useCallback, useEffect, useRef, useState } from "react";

const denied = "Location is off. Allow it in your browser settings, or search by area or PIN.";
const unavailable = "Location isn't available here. Search by area or PIN, or choose a point on the map.";
const retry = "We couldn't find your location. Tap the location button to retry, or search by area or PIN.";

export default function useMapLocation({ userId, mapOpen, setSort }) {
  const storageKey = `trimtime.mapPromptSeen.${userId}`;
  const seen = useRef(null);
  const requestId = useRef(0);
  const [origin, setOrigin] = useState(null);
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
    setHighlight(false);
    setGuidance("");
    setAnnouncement("");
  }, []);

  const requestCurrentLocation = useCallback(({ remindOnFailure = false } = {}) => {
    remember();
    stopLocationRequest();
    const id = requestId.current;
    if (!navigator.geolocation) {
      setGuidance(unavailable);
      return;
    }
    setAnnouncement("Finding your location…");
    function fail(error) {
      if (id !== requestId.current) return;
      setAnnouncement("");
      setGuidance(error?.code === 1 ? denied : retry);
      setHighlight(remindOnFailure);
    }
    try {
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        if (id !== requestId.current) return;
        const { latitude, longitude } = coords;
        if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
            !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
          fail();
          return;
        }
        setOrigin({ latitude, longitude });
        setSort("nearest");
        setSelectingOrigin(false);
        setAnnouncement("Using your current location. Distance is straight-line, not travel time.");
      }, fail, { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 });
    } catch {
      fail();
    }
  }, [remember, setSort, stopLocationRequest]);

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
      if (navigator.geolocation && permission?.state === "granted") {
        requestCurrentLocation({ remindOnFailure: returning });
        return;
      }
      if (!navigator.geolocation || permission?.state === "denied") {
        remember();
        setGuidance(navigator.geolocation ? denied : unavailable);
      } else if (!returning) {
        remember();
        setPromptOpen(true);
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
    setOrigin(point);
    setSelectingOrigin(false);
    setAnnouncement("Manual map location selected. Distance is straight-line, not travel time.");
  }

  return {
    origin, selectingOrigin, promptOpen, highlight: highlight && !origin, guidance, announcement,
    dismissPrompt: () => setPromptOpen(false), requestCurrentLocation, stopLocationRequest,
    toggleMapPick, chooseMapLocation
  };
}
