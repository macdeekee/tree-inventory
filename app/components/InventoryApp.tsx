"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type L from "leaflet";
import {
  Camera,
  Crosshair,
  Download,
  MapPin,
  Plus,
  Save,
  Trash2
} from "lucide-react";

type TreeStatus = "preserve" | "remove" | "review";
type ConflictType = "none" | "driveway" | "building" | "septic" | "utility" | "boundary";
type OverlayType = Exclude<ConflictType, "none">;

type Photo = {
  id: string;
  name: string;
  dataUrl: string;
};

type TreeRecord = {
  id: string;
  latitude: number;
  longitude: number;
  species: string;
  circumferenceIn: number;
  dbhIn: number;
  heightFt: number;
  health: "excellent" | "good" | "fair" | "poor" | "dead";
  status: TreeStatus;
  conflictType: ConflictType;
  notes: string;
  photos: Photo[];
  timberBoardFeet: number;
  firewoodCords: number;
  mulchCubicYards: number;
  createdAt: string;
  updatedAt: string;
};

type PlanShape = {
  id: string;
  type: OverlayType;
  points: Array<[number, number]>;
};

type DraftTree = {
  id?: string;
  latitude: string;
  longitude: string;
  species: string;
  circumferenceIn: string;
  heightFt: string;
  health: TreeRecord["health"];
  status: TreeStatus;
  conflictType: ConflictType;
  notes: string;
  photos: Photo[];
};

const STORAGE_KEY = "tree-inventory-records-v1";
const SHAPES_KEY = "tree-inventory-plan-shapes-v1";

const SPECIES = [
  "Douglas Fir",
  "Western Hemlock",
  "Western Red Cedar",
  "Sitka Spruce",
  "Grand Fir",
  "Lodgepole Pine",
  "Bigleaf Maple",
  "Red Alder"
];

const SPECIES_FACTORS: Record<string, number> = {
  "Douglas Fir": 0.78,
  "Western Hemlock": 0.66,
  "Western Red Cedar": 0.56,
  "Sitka Spruce": 0.7,
  "Grand Fir": 0.64,
  "Lodgepole Pine": 0.52,
  "Bigleaf Maple": 0.42,
  "Red Alder": 0.36
};

const SHAPE_COLORS: Record<OverlayType, string> = {
  driveway: "#7c3aed",
  building: "#111827",
  septic: "#0f766e",
  utility: "#ea580c",
  boundary: "#475569"
};

const defaultDraft: DraftTree = {
  latitude: "",
  longitude: "",
  species: SPECIES[0],
  circumferenceIn: "",
  heightFt: "80",
  health: "good",
  status: "review",
  conflictType: "none",
  notes: "",
  photos: []
};

function makeId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function estimate(species: string, circumferenceIn: number, heightFt: number) {
  const dbhIn = circumferenceIn / Math.PI;
  const factor = SPECIES_FACTORS[species] ?? 0.45;
  const merchantableHeight = Math.max(heightFt * 0.62, 16);
  const timberBoardFeet = Math.max(0, Math.round(dbhIn * dbhIn * merchantableHeight * factor * 0.08));
  const firewoodCords = Number(Math.max(0, (dbhIn * heightFt) / 1800).toFixed(2));
  const mulchCubicYards = Number(Math.max(0, (dbhIn * dbhIn * heightFt) / 4200).toFixed(2));

  return {
    dbhIn: Number(dbhIn.toFixed(1)),
    timberBoardFeet,
    firewoodCords,
    mulchCubicYards
  };
}

function statusLabel(record: TreeRecord) {
  if (record.conflictType !== "none") return "conflict";
  return record.status;
}

function csvEscape(value: string | number) {
  const raw = String(value);
  return /[",\n]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
}

function asCsv(records: TreeRecord[]) {
  const headers = [
    "Tree ID",
    "Latitude",
    "Longitude",
    "Species",
    "Circumference In",
    "DBH In",
    "Height Ft",
    "Health",
    "Status",
    "Conflict Type",
    "Timber Board Feet",
    "Firewood Cords",
    "Mulch Cubic Yards",
    "Photo Count",
    "Notes"
  ];

  const rows = records.map((record) => [
    record.id,
    record.latitude,
    record.longitude,
    record.species,
    record.circumferenceIn,
    record.dbhIn,
    record.heightFt,
    record.health,
    record.status,
    record.conflictType,
    record.timberBoardFeet,
    record.firewoodCords,
    record.mulchCubicYards,
    record.photos.length,
    record.notes
  ]);

  return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n");
}

export default function InventoryApp() {
  const [records, setRecords] = useState<TreeRecord[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored) as TreeRecord[]) : [];
  });
  const [shapes, setShapes] = useState<PlanShape[]>(() => {
    if (typeof window === "undefined") return [];
    const stored = window.localStorage.getItem(SHAPES_KEY);
    return stored ? (JSON.parse(stored) as PlanShape[]) : [];
  });
  const [draft, setDraft] = useState<DraftTree>(defaultDraft);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gpsMessage, setGpsMessage] = useState("GPS not captured");
  const [mapReady, setMapReady] = useState(false);
  const [activeShape, setActiveShape] = useState<OverlayType | null>(null);

  const mapEl = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const leafletRef = useRef<typeof L | null>(null);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  }, [records]);

  useEffect(() => {
    window.localStorage.setItem(SHAPES_KEY, JSON.stringify(shapes));
  }, [shapes]);

  useEffect(() => {
    let cancelled = false;

    async function initMap() {
      if (!mapEl.current || mapRef.current) return;
      const leaflet = await import("leaflet");
      if (cancelled || !mapEl.current) return;

      leafletRef.current = leaflet;
      const map = leaflet.map(mapEl.current, {
        center: [45.55, -122.68],
        zoom: 17,
        zoomControl: false
      });

      leaflet
        .tileLayer(
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
          {
            attribution:
              "Tiles &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community",
            maxZoom: 20
          }
        )
        .addTo(map);

      leaflet.control.zoom({ position: "bottomright" }).addTo(map);
      layersRef.current = leaflet.layerGroup().addTo(map);
      mapRef.current = map;
      setMapReady(true);
    }

    initMap();

    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  const selectedRecord = useMemo(
    () => records.find((record) => record.id === selectedId) ?? null,
    [records, selectedId]
  );

  const totals = useMemo(
    () =>
      records.reduce(
        (sum, record) => ({
          timber: sum.timber + record.timberBoardFeet,
          firewood: sum.firewood + record.firewoodCords,
          mulch: sum.mulch + record.mulchCubicYards,
          preserve: sum.preserve + (record.status === "preserve" ? 1 : 0),
          remove: sum.remove + (record.status === "remove" ? 1 : 0),
          review: sum.review + (record.status === "review" ? 1 : 0),
          conflicts: sum.conflicts + (record.conflictType !== "none" ? 1 : 0)
        }),
        { timber: 0, firewood: 0, mulch: 0, preserve: 0, remove: 0, review: 0, conflicts: 0 }
      ),
    [records]
  );

  const draftEstimate = useMemo(() => {
    const circumference = Number(draft.circumferenceIn);
    const height = Number(draft.heightFt);
    if (!Number.isFinite(circumference) || circumference <= 0) return null;
    return estimate(draft.species, circumference, Number.isFinite(height) ? height : 0);
  }, [draft.circumferenceIn, draft.heightFt, draft.species]);

  useEffect(() => {
    const leaflet = leafletRef.current;
    const group = layersRef.current;
    const map = mapRef.current;
    if (!leaflet || !group || !map) return;

    group.clearLayers();

    shapes.forEach((shape) => {
      if (shape.points.length < 2) return;
      const color = SHAPE_COLORS[shape.type];
      const layer =
        shape.type === "building" || shape.type === "septic" || shape.type === "boundary"
          ? leaflet.polygon(shape.points, { color, weight: 3, fillOpacity: 0.15 })
          : leaflet.polyline(shape.points, { color, weight: 5, opacity: 0.85 });
      layer.addTo(group);
      layer.bindPopup(`${shape.type.replace("-", " ")} overlay`);
    });

    records.forEach((record) => {
      const markerStatus = statusLabel(record);
      const icon = leaflet.divIcon({
        className: "",
        html: `<span class="tree-marker tree-marker--${markerStatus}" style="display:block;width:18px;height:18px"></span>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9]
      });

      leaflet
        .marker([record.latitude, record.longitude], { icon })
        .addTo(group)
        .bindPopup(
          `<strong>${record.id}</strong><br>${record.species}<br>${record.dbhIn}" DBH<br>${record.status}${
            record.conflictType !== "none" ? ` / ${record.conflictType}` : ""
          }`
        )
        .on("click", () => {
          setSelectedId(record.id);
          setDraft({
            id: record.id,
            latitude: String(record.latitude),
            longitude: String(record.longitude),
            species: record.species,
            circumferenceIn: String(record.circumferenceIn),
            heightFt: String(record.heightFt),
            health: record.health,
            status: record.status,
            conflictType: record.conflictType,
            notes: record.notes,
            photos: record.photos
          });
        });
    });

    if (records.length > 0) {
      const bounds = leaflet.latLngBounds(records.map((record) => [record.latitude, record.longitude]));
      map.fitBounds(bounds.pad(0.2), { maxZoom: 18, animate: false });
    }
  }, [mapReady, records, shapes]);

  useEffect(() => {
    const map = mapRef.current;
    const leaflet = leafletRef.current;
    if (!map || !leaflet) return;

    function onClick(event: L.LeafletMouseEvent) {
      if (!activeShape) return;
      const point: [number, number] = [
        Number(event.latlng.lat.toFixed(7)),
        Number(event.latlng.lng.toFixed(7))
      ];
      setShapes((current) => {
        const latest = current[current.length - 1];
        if (latest?.type === activeShape && latest.points.length < 8) {
          return current.map((shape) =>
            shape.id === latest.id ? { ...shape, points: [...shape.points, point] } : shape
          );
        }
        return [...current, { id: makeId("shape"), type: activeShape, points: [point] }];
      });
    }

    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [activeShape, mapReady]);

  const captureGps = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsMessage("Geolocation is not available in this browser");
      return;
    }

    setGpsMessage("Capturing GPS...");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const latitude = Number(position.coords.latitude.toFixed(7));
        const longitude = Number(position.coords.longitude.toFixed(7));
        setDraft((current) => ({
          ...current,
          latitude: String(latitude),
          longitude: String(longitude)
        }));
        setGpsMessage(`Captured within ${Math.round(position.coords.accuracy)} m`);
        mapRef.current?.setView([latitude, longitude], 19);
      },
      (error) => setGpsMessage(error.message),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  }, []);

  function newTree() {
    setSelectedId(null);
    setDraft(defaultDraft);
    captureGps();
  }

  function saveTree() {
    const latitude = Number(draft.latitude);
    const longitude = Number(draft.longitude);
    const circumferenceIn = Number(draft.circumferenceIn);
    const heightFt = Number(draft.heightFt);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !circumferenceIn) {
      setGpsMessage("Latitude, longitude, and circumference are required");
      return;
    }

    const calculated = estimate(draft.species, circumferenceIn, Number.isFinite(heightFt) ? heightFt : 0);
    const now = new Date().toISOString();
    const record: TreeRecord = {
      id: draft.id ?? makeId("tree"),
      latitude,
      longitude,
      species: draft.species,
      circumferenceIn,
      dbhIn: calculated.dbhIn,
      heightFt: Number.isFinite(heightFt) ? heightFt : 0,
      health: draft.health,
      status: draft.status,
      conflictType: draft.conflictType,
      notes: draft.notes,
      photos: draft.photos,
      timberBoardFeet: calculated.timberBoardFeet,
      firewoodCords: calculated.firewoodCords,
      mulchCubicYards: calculated.mulchCubicYards,
      createdAt: selectedRecord?.createdAt ?? now,
      updatedAt: now
    };

    setRecords((current) => {
      const existing = current.some((item) => item.id === record.id);
      return existing
        ? current.map((item) => (item.id === record.id ? record : item))
        : [...current, record];
    });
    setSelectedId(record.id);
    setDraft((current) => ({ ...current, id: record.id }));
  }

  function deleteTree() {
    if (!selectedId) return;
    setRecords((current) => current.filter((record) => record.id !== selectedId));
    setSelectedId(null);
    setDraft(defaultDraft);
  }

  function exportCsv() {
    const blob = new Blob([asCsv(records)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tree-inventory-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function addPhotos(files: FileList | null) {
    if (!files) return;
    const photos = await Promise.all(
      Array.from(files).map(
        (file) =>
          new Promise<Photo>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve({ id: makeId("photo"), name: file.name, dataUrl: String(reader.result) });
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          })
      )
    );
    setDraft((current) => ({ ...current, photos: [...current.photos, ...photos] }));
  }

  return (
    <main className="min-h-screen bg-[#f6f3ed]">
      <header className="sticky top-0 z-20 border-b border-forest-100 bg-forest-900 text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="text-xs uppercase tracking-[0.16em] text-forest-100">PWA Field Survey</p>
            <h1 className="text-lg font-semibold sm:text-2xl">Tree Inventory & Land Development</h1>
          </div>
          <button
            className="inline-flex items-center gap-2 rounded-md bg-white px-3 py-2 text-sm font-semibold text-forest-900"
            onClick={exportCsv}
            disabled={records.length === 0}
          >
            <Download size={16} />
            CSV
          </button>
        </div>
      </header>

      <section className="mx-auto grid max-w-7xl gap-4 px-4 py-4 lg:grid-cols-[420px_minmax(0,1fr)]">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2">
            <Metric label="Trees" value={records.length} />
            <Metric label="Board ft" value={totals.timber} />
            <Metric label="Conflicts" value={totals.conflicts} />
            <Metric label="Firewood" value={totals.firewood.toFixed(1)} suffix="cords" />
          </div>

          <div className="rounded-lg border border-forest-100 bg-white p-4 shadow-panel">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold text-forest-900">
                  {draft.id ? `Edit ${draft.id}` : "New Tree"}
                </h2>
                <p className="text-sm text-slate-600">{gpsMessage}</p>
              </div>
              <button
                className="inline-flex items-center gap-2 rounded-md bg-forest-700 px-3 py-2 text-sm font-semibold text-white"
                onClick={newTree}
              >
                <Plus size={16} />
                New
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-sm">
                <span className="font-medium">Latitude</span>
                <input
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.latitude}
                  onChange={(event) => setDraft({ ...draft, latitude: event.target.value })}
                  inputMode="decimal"
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Longitude</span>
                <input
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.longitude}
                  onChange={(event) => setDraft({ ...draft, longitude: event.target.value })}
                  inputMode="decimal"
                />
              </label>
            </div>

            <button
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md border border-forest-500 px-3 py-2 font-semibold text-forest-700"
              onClick={captureGps}
            >
              <Crosshair size={16} />
              Capture GPS
            </button>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <label className="col-span-2 space-y-1 text-sm">
                <span className="font-medium">Species</span>
                <select
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.species}
                  onChange={(event) => setDraft({ ...draft, species: event.target.value })}
                >
                  {SPECIES.map((species) => (
                    <option key={species}>{species}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Circumference (in)</span>
                <input
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.circumferenceIn}
                  onChange={(event) => setDraft({ ...draft, circumferenceIn: event.target.value })}
                  inputMode="decimal"
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Height (ft)</span>
                <input
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.heightFt}
                  onChange={(event) => setDraft({ ...draft, heightFt: event.target.value })}
                  inputMode="decimal"
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Health</span>
                <select
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.health}
                  onChange={(event) =>
                    setDraft({ ...draft, health: event.target.value as TreeRecord["health"] })
                  }
                >
                  {["excellent", "good", "fair", "poor", "dead"].map((health) => (
                    <option key={health}>{health}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Conflict</span>
                <select
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.conflictType}
                  onChange={(event) =>
                    setDraft({ ...draft, conflictType: event.target.value as ConflictType })
                  }
                >
                  {["none", "driveway", "building", "septic", "utility", "boundary"].map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2">
              {(["preserve", "remove", "review"] as TreeStatus[]).map((status) => (
                <button
                  key={status}
                  className={`rounded-md border px-2 py-2 text-sm font-semibold capitalize ${
                    draft.status === status
                      ? "border-forest-700 bg-forest-700 text-white"
                      : "border-slate-300 bg-white"
                  }`}
                  onClick={() => setDraft({ ...draft, status })}
                >
                  {status}
                </button>
              ))}
            </div>

            {draftEstimate && (
              <div className="mt-4 grid grid-cols-3 gap-2 rounded-md bg-forest-50 p-3 text-center text-sm">
                <Estimate label="DBH" value={`${draftEstimate.dbhIn}"`} />
                <Estimate label="Board ft" value={draftEstimate.timberBoardFeet} />
                <Estimate label="Mulch yd³" value={draftEstimate.mulchCubicYards} />
              </div>
            )}

            <label className="mt-4 block space-y-1 text-sm">
              <span className="font-medium">Notes</span>
              <textarea
                className="min-h-20 w-full rounded-md border border-slate-300 px-3 py-2"
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
              />
            </label>

            <div className="mt-4">
              <label className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-md border border-slate-300 px-3 py-2 font-semibold">
                <Camera size={16} />
                Add Photos
                <input
                  className="sr-only"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  multiple
                  onChange={(event) => addPhotos(event.target.files)}
                />
              </label>
              {draft.photos.length > 0 && (
                <div className="mt-3 grid grid-cols-4 gap-2">
                  {draft.photos.map((photo) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={photo.id}
                      src={photo.dataUrl}
                      alt={photo.name}
                      className="aspect-square rounded-md object-cover"
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="mt-4 grid grid-cols-[1fr_auto] gap-2">
              <button
                className="inline-flex items-center justify-center gap-2 rounded-md bg-forest-700 px-3 py-3 font-semibold text-white"
                onClick={saveTree}
              >
                <Save size={16} />
                Save Tree
              </button>
              <button
                className="rounded-md border border-red-200 px-3 text-red-700 disabled:opacity-40"
                onClick={deleteTree}
                disabled={!selectedId}
                aria-label="Delete selected tree"
              >
                <Trash2 size={18} />
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="overflow-hidden rounded-lg border border-forest-100 bg-white shadow-panel">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-forest-100 p-3">
              <div>
                <h2 className="font-semibold text-forest-900">Satellite Map</h2>
                <p className="text-sm text-slate-600">Tap a tree marker to edit it.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(["driveway", "building", "septic", "utility", "boundary"] as OverlayType[]).map(
                  (type) => (
                    <button
                      key={type}
                      className={`rounded-md border px-2 py-1 text-xs font-semibold capitalize ${
                        activeShape === type ? "border-forest-700 bg-forest-700 text-white" : ""
                      }`}
                      onClick={() => setActiveShape(activeShape === type ? null : type)}
                    >
                      {type}
                    </button>
                  )
                )}
                <button
                  className="rounded-md border px-2 py-1 text-xs font-semibold"
                  onClick={() => setShapes((current) => current.slice(0, -1))}
                  disabled={shapes.length === 0}
                >
                  Undo overlay
                </button>
              </div>
            </div>
            <div className="h-[460px] min-h-[60vh] w-full" ref={mapEl} />
          </div>

          <div className="rounded-lg border border-forest-100 bg-white p-4 shadow-panel">
            <div className="mb-3 flex items-center gap-2">
              <MapPin size={18} className="text-forest-700" />
              <h2 className="font-semibold text-forest-900">Inventory</h2>
            </div>
            <div className="max-h-80 space-y-2 overflow-auto">
              {records.length === 0 ? (
                <p className="text-sm text-slate-600">No tree records yet.</p>
              ) : (
                records.map((record) => (
                  <button
                    key={record.id}
                    className={`grid w-full grid-cols-[1fr_auto] gap-2 rounded-md border p-3 text-left ${
                      selectedId === record.id ? "border-forest-700 bg-forest-50" : "border-slate-200"
                    }`}
                    onClick={() => {
                      setSelectedId(record.id);
                      setDraft({
                        id: record.id,
                        latitude: String(record.latitude),
                        longitude: String(record.longitude),
                        species: record.species,
                        circumferenceIn: String(record.circumferenceIn),
                        heightFt: String(record.heightFt),
                        health: record.health,
                        status: record.status,
                        conflictType: record.conflictType,
                        notes: record.notes,
                        photos: record.photos
                      });
                      mapRef.current?.setView([record.latitude, record.longitude], 19);
                    }}
                  >
                    <span>
                      <span className="block font-semibold text-forest-900">
                        {record.id} · {record.species}
                      </span>
                      <span className="text-sm text-slate-600">
                        {record.dbhIn}&quot; DBH · {record.timberBoardFeet} bd ft · {record.health}
                      </span>
                    </span>
                    <span className="text-right text-xs font-semibold uppercase text-slate-500">
                      {record.conflictType !== "none" ? "conflict" : record.status}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

function Metric({ label, value, suffix }: { label: string; value: string | number; suffix?: string }) {
  return (
    <div className="rounded-lg border border-forest-100 bg-white p-3 shadow-panel">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-forest-900">
        {value}
        {suffix && <span className="ml-1 text-xs font-medium text-slate-500">{suffix}</span>}
      </p>
    </div>
  );
}

function Estimate({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="font-semibold text-forest-900">{value}</p>
    </div>
  );
}
