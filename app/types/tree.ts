import type { Feature, FeatureCollection, Point, Polygon } from "geojson";

export type TreeStatus = "preserve" | "remove" | "future-road" | "future-building";

export interface Tree {
  id: string;
  species: string;
  latitude: number;
  longitude: number;
  status: TreeStatus;
}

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
