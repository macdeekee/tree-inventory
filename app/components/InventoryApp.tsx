"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import dynamic from "next/dynamic";
import { booleanPointInPolygon, point } from "@turf/turf";
import {
  Camera,
  Crosshair,
  Database,
  Download,
  MapPin,
  Plus,
  Save,
  Trash2,
  Upload
} from "lucide-react";
import { propertyBoundaryGeoJson } from "../data/propertyBoundary";
import {
  createInventoryBackup,
  loadInventory,
  parseInventoryBackup,
  replacePersistedInventory,
  requestPersistentStorage,
  saveInventoryDraft,
  saveInventoryRecords
} from "../lib/treePersistence";
import type { ConflictType, DraftTree, Photo, Tree, TreeRecord, TreeStatus } from "../types/tree";

const PropertyBoundaryMap = dynamic(() => import("./PropertyBoundaryMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-[520px] min-h-[62vh] items-center justify-center rounded-lg border border-forest-100 bg-white text-sm text-slate-600 shadow-panel">
      Loading property map...
    </div>
  )
});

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

const GPS_TARGET_ACCURACY_M = 5;
const GPS_MAX_CAPTURE_MS = 30000;

type GpsSample = {
  latitude: string;
  longitude: string;
  accuracyM: number;
};

type BatchDraft = {
  count: string;
  diameterMinIn: string;
  diameterMaxIn: string;
  heightMinFt: string;
  heightMaxFt: string;
  spreadRadiusFt: string;
};

const defaultDraft: DraftTree = {
  latitude: "",
  longitude: "",
  gpsAccuracyM: null,
  species: SPECIES[0],
  circumferenceIn: "",
  heightFt: "80",
  health: "good",
  status: "preserve",
  conflictType: "none",
  notes: "",
  photos: []
};

const defaultBatchDraft: BatchDraft = {
  count: "5",
  diameterMinIn: "8",
  diameterMaxIn: "16",
  heightMinFt: "40",
  heightMaxFt: "80",
  spreadRadiusFt: "25"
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

function statusDisplay(status: TreeStatus) {
  return status.replace("-", " ");
}

function formatGpsAccuracy(accuracyM: number | null) {
  if (accuracyM === null) return "unknown";
  if (accuracyM >= 1000) {
    return `${(accuracyM / 1000).toLocaleString(undefined, {
      maximumFractionDigits: accuracyM >= 10000 ? 0 : 1
    })} km`;
  }
  if (accuracyM >= 10) return `${Math.round(accuracyM)} m`;
  return `${accuracyM.toFixed(1)} m`;
}

function gpsCaptureMessage(accuracyM: number) {
  if (accuracyM > 1000) return `Low GPS accuracy: about ${formatGpsAccuracy(accuracyM)}`;
  if (accuracyM > 50) return `Rough GPS accuracy: about ${formatGpsAccuracy(accuracyM)}`;
  return `Captured within ${formatGpsAccuracy(accuracyM)}`;
}

function gpsProgressMessage(bestAccuracyM: number | null, sampleCount: number) {
  if (bestAccuracyM === null) return "Improving GPS accuracy...";

  return `Improving GPS accuracy... best ${formatGpsAccuracy(bestAccuracyM)} from ${sampleCount} ${
    sampleCount === 1 ? "reading" : "readings"
  }`;
}

function gpsSampleFromPosition(position: GeolocationPosition): GpsSample {
  return {
    latitude: position.coords.latitude.toFixed(7),
    longitude: position.coords.longitude.toFixed(7),
    accuracyM: Number(position.coords.accuracy.toFixed(1))
  };
}

function isInsideProperty(latitude: number, longitude: number) {
  return booleanPointInPolygon(point([longitude, latitude]), propertyBoundaryGeoJson);
}

function interpolateRange(min: number, max: number, index: number, count: number) {
  if (count === 1) return (min + max) / 2;
  return min + ((max - min) * index) / (count - 1);
}

function spreadFromCenter(
  latitude: number,
  longitude: number,
  index: number,
  count: number,
  radiusFt: number
) {
  const radiusM = radiusFt * 0.3048;
  if (radiusM <= 0) return { latitude, longitude };

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const angle = index * goldenAngle;
  const distanceM = Math.sqrt((index + 0.5) / count) * radiusM;
  const latitudeMeters = Math.cos(angle) * distanceM;
  const longitudeMeters = Math.sin(angle) * distanceM;
  const metersPerLatitudeDegree = 111320;
  const metersPerLongitudeDegree = Math.max(
    1,
    metersPerLatitudeDegree * Math.cos((latitude * Math.PI) / 180)
  );

  return {
    latitude: Number((latitude + latitudeMeters / metersPerLatitudeDegree).toFixed(7)),
    longitude: Number((longitude + longitudeMeters / metersPerLongitudeDegree).toFixed(7))
  };
}

function boundedClusterPosition(
  latitude: number,
  longitude: number,
  index: number,
  count: number,
  radiusFt: number
) {
  for (const scale of [1, 0.75, 0.5, 0.25, 0]) {
    const candidate = spreadFromCenter(latitude, longitude, index, count, radiusFt * scale);
    if (isInsideProperty(candidate.latitude, candidate.longitude)) return candidate;
  }

  return { latitude, longitude };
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
    "GPS Accuracy M",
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
    record.gpsAccuracyM ?? "",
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
  const [records, setRecords] = useState<TreeRecord[]>([]);
  const [draft, setDraft] = useState<DraftTree>(defaultDraft);
  const [batchDraft, setBatchDraft] = useState<BatchDraft>(defaultBatchDraft);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gpsMessage, setGpsMessage] = useState("GPS not captured");
  const [isHydrated, setIsHydrated] = useState(false);
  const [isCapturingGps, setIsCapturingGps] = useState(false);
  const [persistenceMessage, setPersistenceMessage] = useState("Loading saved inventory...");
  const gpsWatchIdRef = useRef<number | null>(null);
  const gpsTimeoutRef = useRef<number | null>(null);
  const bestGpsSampleRef = useRef<GpsSample | null>(null);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  const clearGpsCapture = useCallback(() => {
    if (gpsWatchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }

    if (gpsTimeoutRef.current !== null) {
      window.clearTimeout(gpsTimeoutRef.current);
      gpsTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => clearGpsCapture, [clearGpsCapture]);

  useEffect(() => {
    let cancelled = false;

    async function hydrateInventory() {
      try {
        const loaded = await loadInventory();
        if (cancelled) return;

        const loadedDraft = loaded.draft ?? defaultDraft;

        setRecords(loaded.records);
        setDraft(loadedDraft);
        setSelectedId(loadedDraft.id ?? null);
        setIsHydrated(true);

        const persistenceState = await requestPersistentStorage().catch(() => "unsupported" as const);
        if (cancelled) return;

        if (loaded.migratedLegacyRecords) {
          setPersistenceMessage("Upgraded saved records to device database");
        } else if (persistenceState === "persisted") {
          setPersistenceMessage("Saved to persistent device storage");
        } else if (loaded.source === "localStorage") {
          setPersistenceMessage("Saved in browser storage");
        } else {
          setPersistenceMessage("Ready to save to this device");
        }
      } catch (error) {
        if (cancelled) return;
        setIsHydrated(true);
        setPersistenceMessage(error instanceof Error ? error.message : "Unable to load saved inventory");
      }
    }

    hydrateInventory();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isHydrated) return;

    let active = true;

    saveInventoryRecords(records)
      .then(() => {
        if (active) setPersistenceMessage("Inventory saved to this device");
      })
      .catch((error: unknown) => {
        if (active) {
          setPersistenceMessage(error instanceof Error ? error.message : "Unable to save inventory");
        }
      });

    return () => {
      active = false;
    };
  }, [isHydrated, records]);

  useEffect(() => {
    if (!isHydrated) return;

    let active = true;

    saveInventoryDraft(draft).catch((error: unknown) => {
      if (active) {
        setPersistenceMessage(error instanceof Error ? error.message : "Unable to save draft");
      }
    });

    return () => {
      active = false;
    };
  }, [draft, isHydrated]);

  const selectedRecord = useMemo(
    () => records.find((record) => record.id === selectedId) ?? null,
    [records, selectedId]
  );

  const mapTrees = useMemo<Tree[]>(
    () =>
      records.map((record) => ({
        id: record.id,
        species: record.species,
        latitude: record.latitude,
        longitude: record.longitude,
        gpsAccuracyM: record.gpsAccuracyM ?? null,
        status: record.status
      })),
    [records]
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
          futureRoad: sum.futureRoad + (record.status === "future-road" ? 1 : 0),
          futureBuilding: sum.futureBuilding + (record.status === "future-building" ? 1 : 0),
          conflicts: sum.conflicts + (record.conflictType !== "none" ? 1 : 0)
        }),
        {
          timber: 0,
          firewood: 0,
          mulch: 0,
          preserve: 0,
          remove: 0,
          futureRoad: 0,
          futureBuilding: 0,
          conflicts: 0
        }
      ),
    [records]
  );

  const draftEstimate = useMemo(() => {
    const circumference = Number(draft.circumferenceIn);
    const height = Number(draft.heightFt);
    if (!Number.isFinite(circumference) || circumference <= 0) return null;
    return estimate(draft.species, circumference, Number.isFinite(height) ? height : 0);
  }, [draft.circumferenceIn, draft.heightFt, draft.species]);

  const captureGps = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsMessage("Geolocation is not available in this browser");
      return;
    }

    clearGpsCapture();
    bestGpsSampleRef.current = null;
    let sampleCount = 0;
    let finished = false;

    const applySample = (sample: GpsSample) => {
      setDraft((current) => ({
        ...current,
        latitude: sample.latitude,
        longitude: sample.longitude,
        gpsAccuracyM: sample.accuracyM
      }));
    };

    const finishCapture = (fallbackMessage = "Unable to get a GPS fix") => {
      if (finished) return;

      finished = true;
      clearGpsCapture();
      setIsCapturingGps(false);

      const bestSample = bestGpsSampleRef.current;
      if (!bestSample) {
        setGpsMessage(fallbackMessage);
        return;
      }

      applySample(bestSample);
      setGpsMessage(gpsCaptureMessage(bestSample.accuracyM));
    };

    setIsCapturingGps(true);
    setGpsMessage(`Improving GPS accuracy... target ${formatGpsAccuracy(GPS_TARGET_ACCURACY_M)}`);

    gpsTimeoutRef.current = window.setTimeout(() => {
      finishCapture("GPS timed out before this browser returned a location");
    }, GPS_MAX_CAPTURE_MS);

    try {
      gpsWatchIdRef.current = navigator.geolocation.watchPosition(
        (position) => {
          const sample = gpsSampleFromPosition(position);
          sampleCount += 1;

          const currentBest = bestGpsSampleRef.current;
          if (!currentBest || sample.accuracyM < currentBest.accuracyM) {
            bestGpsSampleRef.current = sample;
            applySample(sample);
          }

          const bestAccuracyM = bestGpsSampleRef.current?.accuracyM ?? null;
          if (bestAccuracyM !== null && bestAccuracyM <= GPS_TARGET_ACCURACY_M) {
            finishCapture();
            return;
          }

          setGpsMessage(gpsProgressMessage(bestAccuracyM, sampleCount));
        },
        (error) => {
          const bestSample = bestGpsSampleRef.current;
          if (bestSample) {
            finishCapture();
            return;
          }

          finishCapture(error.message);
        },
        { enableHighAccuracy: true, timeout: GPS_MAX_CAPTURE_MS, maximumAge: 0 }
      );
    } catch (error) {
      finishCapture(error instanceof Error ? error.message : "Unable to start GPS capture");
    }
  }, [clearGpsCapture]);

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

    if (!isInsideProperty(latitude, longitude)) {
      setGpsMessage("Tree location is outside the property boundary");
      return;
    }

    const calculated = estimate(draft.species, circumferenceIn, Number.isFinite(heightFt) ? heightFt : 0);
    const now = new Date().toISOString();
    const record: TreeRecord = {
      id: draft.id ?? makeId("tree"),
      latitude,
      longitude,
      gpsAccuracyM: draft.gpsAccuracyM,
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
    setGpsMessage(
      record.gpsAccuracyM && record.gpsAccuracyM > 50
        ? `Tree saved. ${gpsCaptureMessage(record.gpsAccuracyM)}`
        : "Tree saved inside property boundary"
    );
  }

  function addBatchTrees() {
    const centerLatitude = Number(draft.latitude);
    const centerLongitude = Number(draft.longitude);
    const count = Math.floor(Number(batchDraft.count));
    const diameterMinIn = Number(batchDraft.diameterMinIn);
    const diameterMaxIn = Number(batchDraft.diameterMaxIn);
    const heightMinFt = Number(batchDraft.heightMinFt);
    const heightMaxFt = Number(batchDraft.heightMaxFt);
    const spreadRadiusFt = Number(batchDraft.spreadRadiusFt);

    if (!Number.isFinite(centerLatitude) || !Number.isFinite(centerLongitude)) {
      setGpsMessage("Latitude and longitude are required for batch add");
      return;
    }

    if (!isInsideProperty(centerLatitude, centerLongitude)) {
      setGpsMessage("Batch center is outside the property boundary");
      return;
    }

    if (!Number.isFinite(count) || count < 1 || count > 200) {
      setGpsMessage("Batch tree count must be between 1 and 200");
      return;
    }

    if (
      !Number.isFinite(diameterMinIn) ||
      !Number.isFinite(diameterMaxIn) ||
      diameterMinIn <= 0 ||
      diameterMaxIn < diameterMinIn
    ) {
      setGpsMessage("Diameter range must use positive numbers from low to high");
      return;
    }

    if (
      !Number.isFinite(heightMinFt) ||
      !Number.isFinite(heightMaxFt) ||
      heightMinFt < 0 ||
      heightMaxFt < heightMinFt
    ) {
      setGpsMessage("Height range must use numbers from low to high");
      return;
    }

    if (!Number.isFinite(spreadRadiusFt) || spreadRadiusFt < 0 || spreadRadiusFt > 1000) {
      setGpsMessage("Spread radius must be between 0 and 1000 ft");
      return;
    }

    const now = new Date().toISOString();
    const batchId = makeId("group");
    const batchRecords = Array.from({ length: count }, (_, index) => {
      const dbhIn = Number(interpolateRange(diameterMinIn, diameterMaxIn, index, count).toFixed(1));
      const heightFt = Number(interpolateRange(heightMinFt, heightMaxFt, index, count).toFixed(1));
      const circumferenceIn = Number((dbhIn * Math.PI).toFixed(1));
      const calculated = estimate(draft.species, circumferenceIn, heightFt);
      const location = boundedClusterPosition(
        centerLatitude,
        centerLongitude,
        index,
        count,
        spreadRadiusFt
      );

      return {
        id: `${batchId}-${String(index + 1).padStart(3, "0")}`,
        latitude: location.latitude,
        longitude: location.longitude,
        gpsAccuracyM: draft.gpsAccuracyM,
        species: draft.species,
        circumferenceIn,
        dbhIn: calculated.dbhIn,
        heightFt,
        health: draft.health,
        status: draft.status,
        conflictType: draft.conflictType,
        notes: draft.notes,
        photos: [],
        timberBoardFeet: calculated.timberBoardFeet,
        firewoodCords: calculated.firewoodCords,
        mulchCubicYards: calculated.mulchCubicYards,
        createdAt: now,
        updatedAt: now
      } satisfies TreeRecord;
    });

    setRecords((current) => [...current, ...batchRecords]);
    setSelectedId(null);
    setGpsMessage(`Added ${batchRecords.length} batch trees around the current location`);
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

  function exportBackup() {
    const backup = createInventoryBackup(records, draft);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tree-inventory-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    try {
      const parsed = parseInventoryBackup(await file.text());
      const nextDraft = parsed.draft ?? defaultDraft;
      const replacesExistingData =
        records.length > 0 || draft.id || draft.latitude || draft.longitude || draft.circumferenceIn;

      if (
        replacesExistingData &&
        !window.confirm("Replace the current inventory on this device with this backup file?")
      ) {
        return;
      }

      await replacePersistedInventory(parsed.records, nextDraft);
      setRecords(parsed.records);
      setDraft(nextDraft);
      setSelectedId(nextDraft.id ?? null);
      setPersistenceMessage(`Restored ${parsed.records.length} tree records from backup`);
    } catch (error) {
      setPersistenceMessage(error instanceof Error ? error.message : "Unable to restore backup");
    } finally {
      input.value = "";
    }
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

  const selectTree = useCallback(
    (treeId: string) => {
      const record = records.find((item) => item.id === treeId);
      if (!record) return;
      setSelectedId(record.id);
      setDraft({
        id: record.id,
        latitude: String(record.latitude),
        longitude: String(record.longitude),
        gpsAccuracyM: record.gpsAccuracyM ?? null,
        species: record.species,
        circumferenceIn: String(record.circumferenceIn),
        heightFt: String(record.heightFt),
        health: record.health,
        status: record.status,
        conflictType: record.conflictType,
        notes: record.notes,
        photos: record.photos
      });
    },
    [records]
  );

  return (
    <main className="min-h-screen bg-[#f6f3ed]">
      <header className="sticky top-0 z-20 border-b border-forest-100 bg-forest-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="text-xs uppercase tracking-[0.16em] text-forest-100">PWA Field Survey</p>
            <h1 className="text-lg font-semibold sm:text-2xl">Tree Inventory & Land Development</h1>
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-forest-100">
              <Database size={13} />
              {persistenceMessage}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="inline-flex items-center gap-2 rounded-md bg-white px-3 py-2 text-sm font-semibold text-forest-900 disabled:opacity-50"
              onClick={exportBackup}
              disabled={!isHydrated}
            >
              <Download size={16} />
              Backup
            </button>
            <label
              aria-disabled={!isHydrated}
              className={`inline-flex items-center gap-2 rounded-md border border-white/50 px-3 py-2 text-sm font-semibold text-white ${
                isHydrated ? "cursor-pointer" : "cursor-not-allowed opacity-50"
              }`}
            >
              <Upload size={16} />
              Restore
              <input
                className="sr-only"
                type="file"
                accept="application/json,.json"
                disabled={!isHydrated}
                onChange={importBackup}
              />
            </label>
            <button
              className="inline-flex items-center gap-2 rounded-md border border-white/50 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
              onClick={exportCsv}
              disabled={records.length === 0}
            >
              <Download size={16} />
              CSV
            </button>
          </div>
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
                  onChange={(event) =>
                    setDraft({ ...draft, latitude: event.target.value, gpsAccuracyM: null })
                  }
                  inputMode="decimal"
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">Longitude</span>
                <input
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={draft.longitude}
                  onChange={(event) =>
                    setDraft({ ...draft, longitude: event.target.value, gpsAccuracyM: null })
                  }
                  inputMode="decimal"
                />
              </label>
            </div>

            <button
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md border border-forest-500 px-3 py-2 font-semibold text-forest-700 disabled:opacity-60"
              onClick={captureGps}
              disabled={isCapturingGps}
            >
              <Crosshair size={16} />
              {isCapturingGps ? "Improving GPS..." : "Capture Best GPS"}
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

            <div className="mt-4 grid grid-cols-2 gap-2">
              {(["preserve", "remove", "future-road", "future-building"] as TreeStatus[]).map((status) => (
                <button
                  key={status}
                  className={`rounded-md border px-2 py-2 text-sm font-semibold capitalize ${
                    draft.status === status
                      ? "border-forest-700 bg-forest-700 text-white"
                      : "border-slate-300 bg-white"
                  }`}
                  onClick={() => setDraft({ ...draft, status })}
                >
                  {statusDisplay(status)}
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

            <div className="mt-4 border-t border-forest-100 pt-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="font-semibold text-forest-900">Batch Group</h3>
                <button
                  className="inline-flex items-center gap-2 rounded-md bg-forest-700 px-3 py-2 text-sm font-semibold text-white"
                  onClick={addBatchTrees}
                >
                  <Plus size={16} />
                  Add Batch
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Count</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.count}
                    onChange={(event) => setBatchDraft({ ...batchDraft, count: event.target.value })}
                    inputMode="numeric"
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Spread radius (ft)</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.spreadRadiusFt}
                    onChange={(event) =>
                      setBatchDraft({ ...batchDraft, spreadRadiusFt: event.target.value })
                    }
                    inputMode="decimal"
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Diameter min (in)</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.diameterMinIn}
                    onChange={(event) =>
                      setBatchDraft({ ...batchDraft, diameterMinIn: event.target.value })
                    }
                    inputMode="decimal"
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Diameter max (in)</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.diameterMaxIn}
                    onChange={(event) =>
                      setBatchDraft({ ...batchDraft, diameterMaxIn: event.target.value })
                    }
                    inputMode="decimal"
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Height min (ft)</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.heightMinFt}
                    onChange={(event) =>
                      setBatchDraft({ ...batchDraft, heightMinFt: event.target.value })
                    }
                    inputMode="decimal"
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">Height max (ft)</span>
                  <input
                    className="w-full rounded-md border border-slate-300 px-3 py-2"
                    value={batchDraft.heightMaxFt}
                    onChange={(event) =>
                      setBatchDraft({ ...batchDraft, heightMaxFt: event.target.value })
                    }
                    inputMode="decimal"
                  />
                </label>
              </div>
            </div>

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
          <PropertyBoundaryMap
            trees={mapTrees}
            selectedTreeId={selectedId}
            onSelectTree={selectTree}
            onGpsTreeRequest={newTree}
          />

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
                    onClick={() => selectTree(record.id)}
                  >
                    <span>
                      <span className="block font-semibold text-forest-900">
                        {record.id} · {record.species}
                      </span>
                      <span className="text-sm text-slate-600">
                        {record.dbhIn}&quot; DBH · {record.timberBoardFeet} bd ft · {record.health}
                        {record.gpsAccuracyM !== null && ` · GPS ${formatGpsAccuracy(record.gpsAccuracyM)}`}
                      </span>
                    </span>
                    <span className="text-right text-xs font-semibold uppercase text-slate-500">
                      {record.conflictType !== "none" ? "conflict" : statusDisplay(record.status)}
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
