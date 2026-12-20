import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const defaultCenter = [20.5937, 78.9629];
const tileUrl = import.meta.env.VITE_MAP_TILE_URL
  || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const attribution = import.meta.env.VITE_MAP_ATTRIBUTION
  || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';

function coordinates(location) {
  if (location?.latitude === undefined || location?.latitude === null || location?.latitude === ""
    || location?.longitude === undefined || location?.longitude === null || location?.longitude === "") return null;
  const latitude = Number(location?.latitude);
  const longitude = Number(location?.longitude);
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
    ? [latitude, longitude]
    : null;
}

export default function MapView({
  locations = [],
  selectedId = null,
  center = null,
  userLocation = null,
  onSelect,
  onBoundsChange,
  selectable = false,
  onPick,
  className = ""
}) {
  const element = useRef(null);
  const map = useRef(null);
  const markerLayer = useRef(null);
  const callbacks = useRef({});
  const [tileError, setTileError] = useState(false);

  callbacks.current = { onSelect, onBoundsChange, onPick, selectable };

  useEffect(() => {
    if (!element.current) return undefined;
    const initialCenter = coordinates(center) || defaultCenter;
    const instance = L.map(element.current, {
      scrollWheelZoom: false,
      zoomControl: true,
      preferCanvas: true
    }).setView(initialCenter, coordinates(center) ? 13 : 5);
    const tiles = L.tileLayer(tileUrl, {
      attribution,
      maxZoom: 19,
      updateWhenIdle: true,
      keepBuffer: 2
    }).addTo(instance);
    const markers = L.layerGroup().addTo(instance);
    const publishBounds = () => {
      const bounds = instance.getBounds();
      callbacks.current.onBoundsChange?.({
        west: bounds.getWest(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        north: bounds.getNorth()
      });
    };
    const choosePoint = (event) => {
      if (callbacks.current.selectable) callbacks.current.onPick?.({
        latitude: event.latlng.lat,
        longitude: event.latlng.lng
      });
    };
    tiles.on("tileerror", () => setTileError(true));
    instance.on("moveend", publishBounds);
    instance.on("click", choosePoint);
    publishBounds();

    const observer = new ResizeObserver(() => instance.invalidateSize({ pan: false }));
    observer.observe(element.current);
    map.current = instance;
    markerLayer.current = markers;

    return () => {
      observer.disconnect();
      instance.off("moveend", publishBounds);
      instance.off("click", choosePoint);
      instance.remove();
      map.current = null;
      markerLayer.current = null;
    };
  }, []);

  useEffect(() => {
    const point = coordinates(center);
    if (point && map.current) {
      map.current.setView(point, Math.max(map.current.getZoom(), 13), {
        animate: true,
        duration: 0.35,
        easeLinearity: 0.25
      });
    }
  }, [center?.latitude, center?.longitude]);

  useEffect(() => {
    if (!markerLayer.current) return;
    markerLayer.current.clearLayers();
    for (const location of locations) {
      const point = coordinates(location);
      if (!point) continue;
      const selected = (location.branchId || location.salonId || location.id) === selectedId;
      const waitMinutes = Number(location.waitMinutes);
      const hasWaitEstimate = location.waitMinutes !== null && location.waitMinutes !== undefined
        && location.waitMinutes !== "" && Number.isFinite(waitMinutes) && waitMinutes >= 0;
      const waitLabel = waitMinutes === 0 ? "No wait" : `~${Math.round(waitMinutes)} min`;
      const icon = L.divIcon({
        className: `trimtime-map-marker${hasWaitEstimate ? " wait-estimate" : ""}${selected ? " selected" : ""}`,
        html: hasWaitEstimate
          ? `<span><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"></circle><circle cx="6" cy="18" r="2.5"></circle><path d="m8 7 12 11M8 17 20 6"></path></svg><b>${waitLabel}</b></span>`
          : "<span><i></i></span>",
        iconSize: hasWaitEstimate ? [76, 32] : [28, 36],
        iconAnchor: hasWaitEstimate ? [38, 32] : [14, 34]
      });
      const marker = L.marker(point, { icon, title: location.branchName || location.name || "Salon" })
        .on("click", () => callbacks.current.onSelect?.(location))
        .addTo(markerLayer.current);
      const salonName = location.branchName || location.name || "Salon";
      marker.getElement()?.setAttribute("aria-label", hasWaitEstimate
        ? `${salonName}, estimated wait: ${waitLabel}`
        : `Select ${salonName}`);
    }
  }, [locations, selectedId]);

  useEffect(() => {
    if (!markerLayer.current) return;
    const prior = markerLayer.current.getLayers().find((layer) => layer.options?.className === "trimtime-user-location");
    if (prior) markerLayer.current.removeLayer(prior);
    const point = coordinates(userLocation);
    if (point) {
      L.circleMarker(point, {
        className: "trimtime-user-location",
        radius: 8,
        weight: 3,
        color: "#245CFF",
        fillColor: "#FFFFFF",
        fillOpacity: 1
      }).bindTooltip("Your selected location").addTo(markerLayer.current);
    }
  }, [userLocation?.latitude, userLocation?.longitude]);

  return (
    <div className={`map-view-wrap ${className}`.trim()}>
      <div className="map-view" ref={element} role="application" aria-label="Salon map" />
      {selectable && <p className="map-instructions">Select a point on the map to set the pin.</p>}
      {tileError && <p className="map-warning" role="status">Map tiles are unavailable. Check your map provider configuration or connection; salon details remain available in the list.</p>}
    </div>
  );
}
