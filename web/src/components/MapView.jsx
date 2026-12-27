import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

// The world demo style has no street detail at salon zoom levels.
function fallbackStyle() {
  if (!import.meta.env.DEV) return "https://demotiles.maplibre.org/style.json";
  return {
    version: 8,
    glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
    sources: {
      streets: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256, maxzoom: 19,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
      }
    },
    layers: [{ id: "streets", type: "raster", source: "streets" }]
  };
}

const defaultCenter = { latitude: 20.5937, longitude: 78.9629 };
const apiKey = import.meta.env.VITE_GEOAPIFY_API_KEY || import.meta.env.VITE_GEOAPIFY_KEY || "";

function coordinates(location) {
  if (location?.latitude === undefined || location?.latitude === null || location?.latitude === ""
    || location?.longitude === undefined || location?.longitude === null || location?.longitude === "") return null;
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
    ? { latitude, longitude }
    : null;
}

function makeGeoJSON(locations, selectedId) {
  return {
    type: "FeatureCollection",
    features: locations.flatMap((location) => {
      const point = coordinates(location);
      if (!point) return [];
      const id = String(location.branchId || location.salonId || location.id || "");
      const wait = Number(location.waitMinutes);
      const hasWait = location.waitMinutes !== null && location.waitMinutes !== undefined
        && location.waitMinutes !== "" && Number.isFinite(wait) && wait >= 0;
      return [{
        type: "Feature",
        properties: {
          id,
          name: location.branchName || location.name || "Salon",
          selected: id === String(selectedId || "") ? 1 : 0,
          waitLabel: hasWait ? (wait === 0 ? "No wait" : `~${Math.round(wait)} min`) : ""
        },
        geometry: { type: "Point", coordinates: [point.longitude, point.latitude] }
      }];
    })
  };
}

function MapViewSurface({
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
  zoomControlPosition = "top-left",
  className = ""
}) {
  const element = useRef(null);
  const map = useRef(null);
  const callbacks = useRef({});
  const pickMarker = useRef(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState(false);
  callbacks.current = { onSelect, onBoundsChange, onViewportChange, onPick, selectable, locations, selectedId };

  useEffect(() => {
    if (!element.current) return undefined;
    const initial = coordinates(center) || defaultCenter;
    const initialZoom = Number.isFinite(zoom) ? Math.min(19, Math.max(3, zoom)) : coordinates(center) ? 13 : 5;
    let instance;
    try {
      instance = new maplibregl.Map({
        container: element.current,
        style: apiKey
          ? `https://maps.geoapify.com/v1/styles/osm-carto/style.json?apiKey=${encodeURIComponent(apiKey)}`
          : fallbackStyle(),
        center: [initial.longitude, initial.latitude],
        zoom: initialZoom,
        attributionControl: false,
        cooperativeGestures: true
      });
      map.current = instance;
      instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), zoomControlPosition);
      instance.addControl(new maplibregl.AttributionControl({ compact: !import.meta.env.DEV }));
    } catch (error) {
      instance?.remove();
      if (map.current === instance) map.current = null;
      throw error;
    }
    let providerFallbackStarted = false;

    const publishBounds = () => {
      if (map.current !== instance || !instance.isStyleLoaded()) return;
      const bounds = instance.getBounds();
      callbacks.current.onBoundsChange?.({
        west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth()
      });
      const currentCenter = instance.getCenter();
      callbacks.current.onViewportChange?.({
        center: { latitude: currentCenter.lat, longitude: currentCenter.lng },
        zoom: instance.getZoom()
      });
    };
    const choosePoint = (event) => {
      if (map.current === instance && callbacks.current.selectable) callbacks.current.onPick?.({
        latitude: event.lngLat.lat,
        longitude: event.lngLat.lng
      });
    };
    const mapErrorHandler = (event) => {
      if (map.current !== instance || !event?.error) return;
      setMapError(true);
      if (apiKey && !providerFallbackStarted && !instance.isStyleLoaded()) {
        providerFallbackStarted = true;
        try {
          instance.setStyle(fallbackStyle());
          setMapError(false);
        } catch {
          setMapError(true);
        }
      }
    };
    const selectFeature = (event) => {
      if (map.current !== instance) return;
      const feature = event.features?.[0];
      if (!feature) return;
      const clusterId = feature.properties?.cluster_id;
      if (clusterId !== undefined) {
        const source = instance.getSource("salons");
        source?.getClusterExpansionZoom(clusterId, (error, expansionZoom) => {
          if (!error && map.current === instance) {
            instance.easeTo({ center: feature.geometry.coordinates, zoom: expansionZoom });
          }
        });
        return;
      }
      const selected = callbacks.current.locations.find((location) =>
        String(location.branchId || location.salonId || location.id || "") === String(feature.properties?.id));
      if (selected) callbacks.current.onSelect?.(selected);
    };

    instance.on("error", mapErrorHandler);
    instance.on("moveend", publishBounds);
    instance.on("click", choosePoint);
    const handleLoad = () => {
      if (map.current !== instance) return;
      try {
        instance.addSource("salons", {
          type: "geojson",
          data: makeGeoJSON(callbacks.current.locations, callbacks.current.selectedId),
          cluster: clustered,
          clusterRadius: 44,
          clusterMaxZoom: 15
        });
        if (clustered) {
          instance.addLayer({
            id: "salon-clusters", type: "circle", source: "salons", filter: ["has", "point_count"],
            paint: {
              "circle-color": "#9d4edd",
              "circle-radius": ["step", ["get", "point_count"], 20, 10, 24, 30, 29],
              "circle-stroke-width": 3,
              "circle-stroke-color": "#fff"
            }
          });
          instance.addLayer({
            id: "salon-cluster-count", type: "symbol", source: "salons", filter: ["has", "point_count"],
            layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 13 },
            paint: { "text-color": "#fff" }
          });
        }
        instance.addLayer({
          id: "salon-points", type: "circle", source: "salons",
          ...(clustered ? { filter: ["!", ["has", "point_count"]] } : {}),
          paint: {
            "circle-color": ["case", ["==", ["get", "selected"], 1], "#245cff", "#9d4edd"],
            "circle-radius": ["case", ["==", ["get", "selected"], 1], 10, 8],
            "circle-stroke-width": 3,
            "circle-stroke-color": "#fff"
          }
        });
        instance.addLayer({
          id: "salon-labels", type: "symbol", source: "salons",
          ...(clustered ? { filter: ["!", ["has", "point_count"]] } : {}),
          layout: {
            "text-field": ["case", ["!=", ["get", "waitLabel"], ""], ["get", "waitLabel"], ["get", "name"]],
            "text-size": 11,
            "text-offset": [0, 1.65],
            "text-anchor": "top",
            "text-max-width": 14
          },
          paint: {
            "text-color": "#1b1b3a",
            "text-halo-color": "#fff",
            "text-halo-width": 1.5
          }
        });
        instance.on("click", "salon-points", selectFeature);
        instance.on("click", "salon-labels", selectFeature);
        if (clustered) {
          instance.on("click", "salon-clusters", selectFeature);
          instance.on("mouseenter", "salon-clusters", () => {
            if (map.current === instance) instance.getCanvas().style.cursor = "pointer";
          });
          instance.on("mouseleave", "salon-clusters", () => {
            if (map.current === instance) instance.getCanvas().style.cursor = "";
          });
        }
        instance.on("mouseenter", "salon-points", () => {
          if (map.current === instance) instance.getCanvas().style.cursor = "pointer";
        });
        instance.on("mouseleave", "salon-points", () => {
          if (map.current === instance) instance.getCanvas().style.cursor = "";
        });
        setMapReady(true);
        publishBounds();
      } catch {
        setMapError(true);
      }
    };
    instance.on("load", handleLoad);

    const observer = new ResizeObserver(() => {
      if (map.current === instance) instance.resize();
    });
    observer.observe(element.current);
    return () => {
      instance.off("load", handleLoad);
      instance.off("error", mapErrorHandler);
      instance.off("moveend", publishBounds);
      instance.off("click", choosePoint);
      observer.disconnect();
      if (map.current === instance) {
        pickMarker.current?.remove();
        pickMarker.current = null;
        map.current = null;
      }
      instance.remove();
    };
  }, []);

  useEffect(() => {
    const point = coordinates(center);
    if (!point || !map.current) return;
    const currentCenter = map.current.getCenter();
    const targetZoom = Number.isFinite(zoom) ? Math.min(19, Math.max(3, zoom)) : Math.max(map.current.getZoom(), 13);
    if (Math.abs(currentCenter.lat - point.latitude) < 0.000001
      && Math.abs(currentCenter.lng - point.longitude) < 0.000001
      && map.current.getZoom() === targetZoom) return;
    map.current.easeTo({
      center: [point.longitude, point.latitude],
      zoom: targetZoom,
      duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 350
    });
  }, [center?.latitude, center?.longitude, zoom]);

  useEffect(() => {
    const instance = map.current;
    if (!instance?.isStyleLoaded() || !instance.getSource("salons")) return;
    instance.getSource("salons").setData(makeGeoJSON(locations, selectedId));
  }, [locations, selectedId]);

  useEffect(() => {
    const instance = map.current;
    const point = coordinates(userLocation);
    if (!mapReady || !instance) return;
    if (!point) {
      pickMarker.current?.remove();
      pickMarker.current = null;
      return;
    }
    if (!pickMarker.current) {
      const markerElement = document.createElement("div");
      markerElement.className = "trimtime-user-location";
      markerElement.setAttribute("aria-label", `${userLocationLabel}. Drag to adjust the location.`);
      markerElement.setAttribute("role", "img");
      markerElement.innerHTML = '<span aria-hidden="true"><i></i></span>';
      const marker = new maplibregl.Marker({ element: markerElement, anchor: "center", draggable: true })
        .setLngLat([point.longitude, point.latitude])
        .addTo(instance);
      marker.on("dragend", () => {
        if (map.current !== instance) return;
        const position = marker.getLngLat();
        callbacks.current.onPick?.({ latitude: position.lat, longitude: position.lng });
      });
      pickMarker.current = marker;
    } else {
      pickMarker.current.setLngLat([point.longitude, point.latitude]);
    }
    pickMarker.current.setDraggable(selectable);
    const markerElement = pickMarker.current.getElement();
    markerElement.setAttribute("aria-label", selectable
      ? `${userLocationLabel}. Drag to adjust the location.`
      : userLocationLabel);
  }, [mapReady, selectable, userLocation?.latitude, userLocation?.longitude, userLocationLabel]);

  return (
    <div className={`map-view-wrap ${className}`.trim()}>
      <div className="map-view" ref={element} role="application" aria-label="Salon map" />
      {locations.length > 0 && <div className="sr-only" aria-label="Salons on map">
        {locations.filter((location) => coordinates(location)).map((location) => {
          const label = location.branchName || location.name || "Salon";
          const wait = Number(location.waitMinutes);
          const waitDescription = location.waitMinutes !== null && location.waitMinutes !== undefined
            && location.waitMinutes !== "" && Number.isFinite(wait) && wait >= 0
            ? `, estimated wait ${wait === 0 ? "none" : `${Math.round(wait)} minutes`}`
            : "";
          return <button type="button" key={location.branchId || location.salonId || location.id}
            aria-pressed={(location.branchId || location.salonId || location.id) === selectedId}
            onClick={() => callbacks.current.onSelect?.(location)}>
            Select {label}{waitDescription}
          </button>;
        })}
      </div>}
      {selectable && <p className="map-instructions">Select a point on the map or drag the pin to set the location.</p>}
      {mapError && <p className="map-warning" role="status">Map service is unavailable. Check your map configuration or connection; salon details remain available in the list.</p>}
    </div>
  );
}

class MapErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    console.error("TrimTime map failed; displaying the map-specific fallback.");
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={`map-view-wrap ${this.props.className || ""}`.trim()}>
        <div className="map-view-error" role="alert">
          <p>The map could not be loaded. Salon details remain available in the list.</p>
          <button type="button" className="button button-secondary" onClick={() => this.setState({ failed: false })}>
            Try map again
          </button>
        </div>
      </div>
    );
  }
}

export default function MapView(props) {
  return (
    <MapErrorBoundary className={props.className}>
      <MapViewSurface {...props} />
    </MapErrorBoundary>
  );
}
