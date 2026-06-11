"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LatLngBoundsExpression, LatLngExpression } from "leaflet";
import { createLeafletContext, LeafletProvider } from "@react-leaflet/core";
import { CircleMarker, GeoJSON, Marker, TileLayer, Tooltip, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import * as turf from "@turf/turf";
import { boundaryPoints, propertyBoundaryGeoJson, treesToGeoJson } from "../data/propertyBoundary";
import type { Tree, TreeStatus } from "../types/tree";

const STATUS_STYLES: Record<TreeStatus, { label: string; color: string }> = {
  preserve: { label: "Preserve", color: "#2f8f46" },
  remove: { label: "Remove", color: "#c33a32" },
  "future-road": { label: "Future Road", color: "#7c3aed" },
  "future-building": { label: "Future Building", color: "#111827" }
};

type PropertyBoundaryMapProps = {
  trees: Tree[];
  selectedTreeId?: string | null;
  onSelectTree?: (treeId: string) => void;
  onGpsTreeRequest?: () => void;
};

type BoundaryStats = {
  squareMeters: number;
  hectares: number;
  acres: number;
};

type StableMapContainerProps = {
  center: LatLngExpression;
  zoom: number;
  zoomControl: boolean;
  className: string;
  children: ReactNode;
};

function getSmoothedBoundary() {
  const closedCoordinates = propertyBoundaryGeoJson.geometry.coordinates[0];
  const smoothedLine = turf.bezierSpline(turf.lineString(closedCoordinates), {
    resolution: 12000,
    sharpness: 0.72
  });
  const smoothedCoordinates = smoothedLine.geometry.coordinates;
  const first = smoothedCoordinates[0];
  const last = smoothedCoordinates[smoothedCoordinates.length - 1];

  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    smoothedCoordinates.push(first);
  }

  return {
    ...propertyBoundaryGeoJson,
    properties: {
      ...propertyBoundaryGeoJson.properties,
      smoothed: true
    },
    geometry: {
      type: "Polygon" as const,
      coordinates: [smoothedCoordinates]
    }
  };
}

function FitBoundary({ bounds }: { bounds: LatLngBoundsExpression }) {
  const map = useMap();

  useEffect(() => {
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 18, animate: false });
  }, [bounds, map]);

  return null;
}

function ZoomState({ onZoom }: { onZoom: (zoom: number) => void }) {
  const map = useMapEvents({
    zoomend: () => onZoom(map.getZoom())
  });

  useEffect(() => {
    onZoom(map.getZoom());
  }, [map, onZoom]);

  return null;
}

function treeIcon(status: TreeStatus, isSelected: boolean) {
  const size = isSelected ? 22 : 18;
  const border = isSelected ? 3 : 2;
  const color = STATUS_STYLES[status].color;

  return L.divIcon({
    className: "",
    html: `<span class="tree-square-marker" style="width:${size}px;height:${size}px;border-width:${border}px;background:${color}"></span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  });
}

function StableMapContainer({
  center,
  zoom,
  zoomControl,
  className,
  children
}: StableMapContainerProps) {
  const mapRef = useRef<L.Map | null>(null);
  const initialViewRef = useRef({ center, zoom, zoomControl });
  const [mapContext, setMapContext] = useState<ReturnType<typeof createLeafletContext> | null>(null);

  const containerRef = useCallback((node: HTMLDivElement | null) => {
    if (node === null) {
      mapRef.current?.remove();
      mapRef.current = null;
      setMapContext(null);
      return;
    }

    if (mapRef.current) return;

    const map = new L.Map(node, {
      zoomControl: initialViewRef.current.zoomControl
    });
    map.setView(initialViewRef.current.center, initialViewRef.current.zoom);

    mapRef.current = map;
    const context = createLeafletContext(map);
    setMapContext(context);
  }, []);

  return (
    <div ref={containerRef} className={className}>
      {mapContext ? <LeafletProvider value={mapContext}>{children}</LeafletProvider> : null}
    </div>
  );
}

export default function PropertyBoundaryMap({
  trees,
  selectedTreeId,
  onSelectTree,
  onGpsTreeRequest
}: PropertyBoundaryMapProps) {
  const [smoothBoundary, setSmoothBoundary] = useState(false);
  const [zoom, setZoom] = useState(17);
  const boundaryFeature = useMemo(
    () => (smoothBoundary ? getSmoothedBoundary() : propertyBoundaryGeoJson),
    [smoothBoundary]
  );
  const treeFeatureCollection = useMemo(() => treesToGeoJson(trees), [trees]);
  const stats = useMemo<BoundaryStats>(() => {
    const squareMeters = turf.area(propertyBoundaryGeoJson);
    return {
      squareMeters,
      hectares: squareMeters / 10000,
      acres: squareMeters / 4046.8564224
    };
  }, []);
  const bounds = useMemo<LatLngBoundsExpression>(
    () => boundaryPoints.map(([latitude, longitude]) => [latitude, longitude]),
    []
  );
  const center = useMemo<LatLngExpression>(() => boundaryPoints[0], []);
  const showWaypointLabels = zoom >= 18;

  return (
    <div className="overflow-hidden rounded-lg border border-forest-100 bg-white shadow-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-forest-100 p-3">
        <div>
          <h2 className="font-semibold text-forest-900">Property Boundary Map</h2>
          <p className="text-sm text-slate-600">
            {stats.squareMeters.toLocaleString(undefined, { maximumFractionDigits: 0 })} m² ·{" "}
            {stats.hectares.toFixed(2)} ha · {stats.acres.toFixed(2)} ac
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={`rounded-md border px-3 py-2 text-sm font-semibold ${
              smoothBoundary ? "border-forest-700 bg-forest-700 text-white" : "border-slate-300 bg-white"
            }`}
            onClick={() => setSmoothBoundary((current) => !current)}
          >
            Spline smoothing
          </button>
          <button
            className="rounded-md bg-forest-700 px-3 py-2 text-sm font-semibold text-white"
            onClick={onGpsTreeRequest}
          >
            Add Tree At Current Location
          </button>
        </div>
      </div>

      <div className="h-[520px] min-h-[62vh] w-full">
        <StableMapContainer center={center} zoom={17} zoomControl={false} className="h-full w-full">
          <FitBoundary bounds={bounds} />
          <ZoomState onZoom={setZoom} />
          <TileLayer
            attribution="Tiles &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community"
            maxZoom={20}
            url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          />
          <GeoJSON
            key={smoothBoundary ? "smooth-boundary" : "raw-boundary"}
            data={boundaryFeature}
            style={{
              color: "#14532d",
              fillColor: "#22c55e",
              fillOpacity: 0.2,
              opacity: 0.95,
              weight: 3
            }}
          />
          {boundaryPoints.map(([latitude, longitude], index) => (
            <CircleMarker
              key={`${latitude}-${longitude}`}
              center={[latitude, longitude]}
              radius={4}
              pathOptions={{ color: "#f8fafc", fillColor: "#14532d", fillOpacity: 1, weight: 2 }}
            >
              {showWaypointLabels && (
                <Tooltip direction="top" offset={[0, -6]} permanent>
                  {index + 1}
                </Tooltip>
              )}
            </CircleMarker>
          ))}
          {treeFeatureCollection.features.map((feature) => {
            const [longitude, latitude] = feature.geometry.coordinates;
            return (
              <Marker
                key={feature.properties.id}
                position={[latitude, longitude]}
                icon={treeIcon(feature.properties.status, feature.properties.id === selectedTreeId)}
                eventHandlers={{
                  click: () => onSelectTree?.(feature.properties.id)
                }}
              >
                <Tooltip direction="top" offset={[0, -12]}>
                  <span className="font-semibold">{feature.properties.species}</span>
                  <br />
                  {STATUS_STYLES[feature.properties.status].label}
                </Tooltip>
              </Marker>
            );
          })}
        </StableMapContainer>
      </div>

      <div className="grid gap-3 border-t border-forest-100 p-3 text-sm sm:grid-cols-[1fr_auto]">
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {(Object.keys(STATUS_STYLES) as TreeStatus[]).map((status) => (
            <span key={status} className="inline-flex items-center gap-2 text-slate-700">
              <span className="inline-block h-3 w-3 border border-white shadow" style={{ background: STATUS_STYLES[status].color }} />
              {STATUS_STYLES[status].label}
            </span>
          ))}
        </div>
        <span className="text-slate-500">
          GeoJSON layers: boundary polygon, waypoint points, tree points
        </span>
      </div>
    </div>
  );
}
