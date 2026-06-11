import type { Feature, FeatureCollection, Point, Polygon } from "geojson";

export type TreeStatus = "preserve" | "remove" | "future-road" | "future-building";
export type ConflictType = "none" | "driveway" | "building" | "septic" | "utility" | "boundary";

export type Photo = {
  id: string;
  name: string;
  dataUrl: string;
};

export interface Tree {
  id: string;
  species: string;
  latitude: number;
  longitude: number;
  gpsAccuracyM: number | null;
  status: TreeStatus;
}

export type TreeHealth = "excellent" | "good" | "fair" | "poor" | "dead";

export type TreeRecord = {
  id: string;
  latitude: number;
  longitude: number;
  gpsAccuracyM: number | null;
  species: string;
  circumferenceIn: number;
  dbhIn: number;
  heightFt: number;
  health: TreeHealth;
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

export type DraftTree = {
  id?: string;
  latitude: string;
  longitude: string;
  gpsAccuracyM: number | null;
  species: string;
  circumferenceIn: string;
  heightFt: string;
  health: TreeHealth;
  status: TreeStatus;
  conflictType: ConflictType;
  notes: string;
  photos: Photo[];
};

export type InventoryBackup = {
  app: "tree-inventory-survey-app";
  schemaVersion: 2;
  exportedAt: string;
  records: TreeRecord[];
  draft: DraftTree;
};

export type PropertyBoundaryFeature = Feature<
  Polygon,
  {
    name: string;
  }
>;

export type TreeFeature = Feature<
  Point,
  {
    id: string;
    species: string;
    status: TreeStatus;
  }
>;

export type MapFeatureCollection = FeatureCollection<
  Polygon | Point,
  PropertyBoundaryFeature["properties"] | TreeFeature["properties"]
>;
