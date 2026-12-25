import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { MarkerClusterGroup } from "leaflet.markercluster";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";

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
  zoom = null,
  userLocation = null,
  userLocationLabel = "Your location",
  onSelect,
  onBoundsChange,
  onViewportChange,
  selectable = false,
  onPick,
  clustered = false,
  zoomControlPosition = "topleft",
  className = ""
}) {
  const element = useRef(null);
  const map = useRef(null);
  const markerLayer = useRef(null);
  const callbacks = useRef({});
  const [tileError, setTileError] = useState(false);

  callbacks.current = { onSelect, onBoundsChange, onViewportChange, onPick, selectable };

  useEffect(() => {
    if (!element.current) return undefined;
    const initialCenter = coordinates(center) || defaultCenter;
    const initialZoom = Number.isFinite(zoom) ? Math.min(19, Math.max(3, zoom)) : coordinates(center) ? 13 : 5;
    const instance = L.map(element.current, {
      scrollWheelZoom: false,
      zoomControl: false,
      preferCanvas: true
    }).setView(initialCenter, initialZoom);
    L.control.zoom({ position: zoomControlPosition }).addTo(instance);
    const tiles = L.tileLayer(tileUrl, {
      attribution,
      maxZoom: 19,
      updateWhenIdle: true,
      keepBuffer: 2
    }).addTo(instance);
    const markers = clustered
      ? new MarkerClusterGroup({
        maxClusterRadius: 44,
        disableClusteringAtZoom: 16,
        showCoverageOnHover: false,
        iconCreateFunction: (cluster) => L.divIcon({
          className: "trimtime-map-cluster",
          html: `<span>${cluster.getChildCount()}</span>`,
          iconSize: [42, 42]
        })
      }).addTo(instance)
      : L.layerGroup().addTo(instance);
    const publishBounds = (publishViewport = true) => {
      const bounds = instance.getBounds();
      callbacks.current.onBoundsChange?.({
        west: bounds.getWest(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        north: bounds.getNorth()
      });
      if (!publishViewport) return;
      const currentCenter = instance.getCenter();
      callbacks.current.onViewportChange?.({
        center: { latitude: currentCenter.lat, longitude: currentCenter.lng },
        zoom: instance.getZoom()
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
    publishBounds(false);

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
      const targetZoom = Number.isFinite(zoom) ? Math.min(19, Math.max(3, zoom)) : Math.max(map.current.getZoom(), 13);
      const currentCenter = map.current.getCenter();
      if (Math.abs(currentCenter.lat - point[0]) < 0.000001
        && Math.abs(currentCenter.lng - point[1]) < 0.000001
        && map.current.getZoom() === targetZoom) return;
      map.current.setView(point, targetZoom, {
        animate: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        duration: 0.35,
        easeLinearity: 0.25
      });
    }
  }, [center?.latitude, center?.longitude, zoom]);

  useEffect(() => {
    if (!markerLayer.current) return;
    markerLayer.current.clearLayers();
    for (const [index, location] of locations.entries()) {
      const point = coordinates(location);
      if (!point) continue;
      const selected = (location.branchId || location.salonId || location.id) === selectedId;
      const waitMinutes = Number(location.waitMinutes);
      const hasWaitEstimate = location.waitMinutes !== null && location.waitMinutes !== undefined
        && location.waitMinutes !== "" && Number.isFinite(waitMinutes) && waitMinutes >= 0;
      const waitLabel = waitMinutes === 0 ? "No wait" : `~${Math.round(waitMinutes)} min`;
      const icon = L.divIcon({
        className: `trimtime-map-marker${hasWaitEstimate ? " wait-estimate" : ""}${selected ? " selected" : ""}${index % 2 ? " blue" : ""}`,
        html: hasWaitEstimate
          ? `<span><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"></circle><circle cx="6" cy="18" r="2.5"></circle><path d="m8 7 12 11M8 17 20 6"></path></svg><b>${waitLabel}</b></span>`
          : "<span><i></i></span>",
        iconSize: hasWaitEstimate ? [92, 48] : [28, 36],
        iconAnchor: hasWaitEstimate ? [46, 48] : [14, 34]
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
    // Keep the selected point independent of salon marker refreshes.
    const point = coordinates(userLocation);
    if (map.current && point) {
      const marker = L.marker(point, {
        title: userLocationLabel,
        icon: L.divIcon({
          className: "trimtime-user-location",
          html: '<span aria-hidden="true"><i></i></span>',
          iconSize: [48, 48],
          iconAnchor: [24, 24]
        }),
        interactive: false,
        keyboard: false,
      }).bindTooltip(userLocationLabel).addTo(map.current);
      return () => marker.remove();
    }
  }, [userLocation?.latitude, userLocation?.longitude, userLocationLabel]);

  return (
    <div className={`map-view-wrap ${className}`.trim()}>
      <div className="map-view" ref={element} role="application" aria-label="Salon map" />
      {selectable && <p className="map-instructions">Select a point on the map to set the pin.</p>}
      {tileError && <p className="map-warning" role="status">Map tiles are unavailable. Check your map provider configuration or connection; salon details remain available in the list.</p>}
    </div>
  );
}
