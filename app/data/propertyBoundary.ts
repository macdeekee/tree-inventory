import type { FeatureCollection, LineString, Point } from "geojson";
import type { PropertyBoundaryFeature, Tree, TreeFeature } from "../types/tree";

export const boundaryPoints: Array<[number, number]> = [
  [48.39539, -123.92982],
  [48.39511, -123.92844],
  [48.39487, -123.92697],
  [48.39453, -123.92503],
  [48.39422, -123.92311],
  [48.39405, -123.9228],
  [48.39368, -123.92281],
  [48.39391, -123.92339],
  [48.3941, -123.92404],
  [48.39419, -123.92442],
  [48.39425, -123.9248],
  [48.39457, -123.92691],
  [48.3949, -123.92903],
  [48.39496, -123.92958],
  [48.39497, -123.92985]
];

export function closeLatLngRing(points: Array<[number, number]>) {
  const ring = [...points];
  const first = ring[0];
  const last = ring[ring.length - 1];

  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    ring.push(first);
  }

  return ring;
}

export function toGeoJsonRing(points: Array<[number, number]>) {
  return closeLatLngRing(points).map(([latitude, longitude]) => [longitude, latitude]);
}

export const propertyBoundaryGeoJson: PropertyBoundaryFeature = {
  type: "Feature",
  properties: {
    name: "Main Property"
  },
  geometry: {
    type: "Polygon",
    coordinates: [toGeoJsonRing(boundaryPoints)]
  }
};

export const boundaryWaypointGeoJson: FeatureCollection<Point, { label: string }> = {
  type: "FeatureCollection",
  features: boundaryPoints.map(([latitude, longitude], index) => ({
    type: "Feature",
    properties: {
      label: String(index + 1)
    },
    geometry: {
      type: "Point",
      coordinates: [longitude, latitude]
    }
  }))
};

export const boundaryLineGeoJson: FeatureCollection<LineString, { name: string }> = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        name: "Main Property Boundary"
      },
      geometry: {
        type: "LineString",
        coordinates: toGeoJsonRing(boundaryPoints)
      }
    }
  ]
};

export function treesToGeoJson(trees: Tree[]): FeatureCollection<Point, TreeFeature["properties"]> {
  return {
    type: "FeatureCollection",
    features: trees.map((tree) => ({
      type: "Feature",
      properties: {
        id: tree.id,
        species: tree.species,
        status: tree.status
      },
      geometry: {
        type: "Point",
        coordinates: [tree.longitude, tree.latitude]
      }
    }))
  };
}
