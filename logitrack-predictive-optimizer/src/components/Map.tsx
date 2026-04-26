import React, { useEffect } from "react";
import { MapContainer, TileLayer, Polyline, Circle, Marker, Popup, useMap, useMapEvents, LayersControl } from "react-leaflet";
import L from "leaflet";
import { cn } from "@/src/lib/utils";

// Fix Leaflet marker icons
// @ts-ignore
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

interface Location {
  place: string;
  lat: number;
  lng: number;
}

interface Disruption {
  id: string;
  type: string;
  severity: number;
  location: Location;
  radiusKm: number;
}

interface RoutePath {
  id: string;
  name: string;
  coordinates: [number, number][];
}

interface RouteScore {
  routeId: string;
  status: "CHOSEN" | "ALTERNATIVE" | "DISQUALIFIED";
}

interface MapProps {
  routes: RoutePath[];
  disruptions: Disruption[];
  scores: RouteScore[];
  selectedRouteId?: string;
  truckPos?: [number, number];
  dynamicRoutes?: any[];
  searchMarkers?: { start?: [number, number]; end?: [number, number] };
  center?: [number, number];
  onMapClick?: (latlng: [number, number]) => void;
}

function MapEvents({ onClick }: { onClick?: (latlng: [number, number]) => void }) {
  useMapEvents({
    click: (e) => {
      if (onClick) onClick([e.latlng.lat, e.latlng.lng]);
    },
  });
  return null;
}

function ChangeView({ center, zoom }: { center: [number, number]; zoom?: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView(center, zoom || map.getZoom());
  }, [center, map, zoom]);
  return null;
}

const FitBounds: React.FC<{ routes: any[], selectedId?: string }> = ({ routes, selectedId }) => {
  const map = useMap();
  useEffect(() => {
    if (routes && routes.length > 0) {
      const targetRoute = selectedId ? routes.find(r => r.id === selectedId) : routes[0];
      if (targetRoute && targetRoute.geometry?.coordinates) {
        const coords = targetRoute.geometry.coordinates;
        if (coords.length > 0) {
          const bounds = L.latLngBounds(coords.map((c: any) => [c[1], c[0]]));
          map.fitBounds(bounds, { padding: [50, 50], animate: true });
        }
      }
    }
  }, [routes, selectedId, map]);
  return null;
};

export const LogisticsMap: React.FC<MapProps> = ({ routes, disruptions, scores, selectedRouteId, truckPos, dynamicRoutes, searchMarkers, center, onMapClick }) => {
  const defaultCenter: [number, number] = [23.5120, 80.3290]; // Center of India

  const getRouteColor = (routeId: string) => {
    const score = scores.find(s => s.routeId === routeId);
    if (!score) return "#A3A398"; // natural-secondary
    if (score.status === "CHOSEN") return "#5A5A40"; // natural-primary
    if (score.status === "DISQUALIFIED") return "#ef4444"; // red remains red for danger
    return "#A3A398"; // natural-secondary
  };

  // Convert GeoJSON geometry to Leaflet handles
  const renderDynamicRoute = (route: any) => {
    if (!route.geometry || !route.geometry.coordinates) return null;
    const positions = route.geometry.coordinates.map((c: [number, number]) => [c[1], c[0]]); // [lat, lng]
    
    // Color coding: Optimized -> Green, Risk -> Red, Alternative -> Blue
    const color = route.classification === "Optimized" ? "#22c55e" : 
                  route.classification === "Risk" ? "#ef4444" : "#3b82f6";
    
    const isSelected = selectedRouteId === route.id;

    return (
      <Polyline
        key={route.id}
        positions={positions}
        pathOptions={{
          color,
          weight: isSelected ? 8 : 4,
          opacity: isSelected ? 1 : 0.4,
          lineCap: "round",
          lineJoin: "round",
        }}
        eventHandlers={{
          click: (e) => {
            // Selected via panel normally, but click could also work
          }
        }}
      >
        <Popup>
          <div className="font-sans text-[11px] p-1">
            <div className={cn(
              "font-bold uppercase tracking-tighter mb-1",
              route.classification === "Optimized" ? "text-green-600" : 
              route.classification === "Risk" ? "text-red-600" : "text-blue-600"
            )}>
              {route.classification} Vector
            </div>
            <p className="font-bold text-natural-primary">{route.summary}</p>
            <div className="flex gap-3 mt-1 opacity-70">
              <span className="font-bold">{route.distance} km</span>
              <span className="font-bold">{route.duration} mins</span>
            </div>
          </div>
        </Popup>
      </Polyline>
    );
  };

  return (
    <div className="w-full h-full rounded-xl overflow-hidden shadow-inner border border-natural-border relative group">
      <MapContainer 
        center={defaultCenter} 
        zoom={5} 
        scrollWheelZoom={true}
        dragging={true}
        doubleClickZoom={true}
        touchZoom={true}
        className="w-full h-full z-0 h-full"
      >
        <ChangeView center={center || defaultCenter} zoom={center ? 10 : 5} />
        <MapEvents onClick={onMapClick} />
        <FitBounds routes={dynamicRoutes || []} selectedId={selectedRouteId} />

        <LayersControl position="topright">
          <LayersControl.BaseLayer checked name="Road Map">
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
          </LayersControl.BaseLayer>
          <LayersControl.BaseLayer name="Satellite View">
            <TileLayer
              attribution='&copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            />
          </LayersControl.BaseLayer>
        </LayersControl>
        
        {routes.map((route) => (
          <Polyline
            key={route.id}
            positions={route.coordinates}
            pathOptions={{ 
              color: getRouteColor(route.id), 
              weight: selectedRouteId === route.id ? 6 : 4,
              opacity: selectedRouteId === route.id ? 1 : 0.6,
              dashArray: scores.find(s => s.routeId === route.id)?.status === "DISQUALIFIED" ? "10, 10" : ""
            }}
          >
            <Popup>
              <div className="font-sans">
                <p className="font-bold">{route.name}</p>
                <p className="text-xs text-natural-muted">
                  Status: {scores.find(s => s.routeId === route.id)?.status || "PENDING"}
                </p>
              </div>
            </Popup>
          </Polyline>
        ))}

        {dynamicRoutes?.map(renderDynamicRoute)}

        {searchMarkers?.start && (
          <Marker position={searchMarkers.start}>
            <Popup>Origin Node</Popup>
          </Marker>
        )}
        {searchMarkers?.end && (
          <Marker position={searchMarkers.end}>
            <Popup>Destination Node</Popup>
          </Marker>
        )}

        {disruptions.map((d) => (
          <Circle
            key={d.id}
            center={[d.location.lat, d.location.lng]}
            radius={d.radiusKm * 1000}
            pathOptions={{ 
              color: "#FF4E00", 
              fillColor: "#FF4E00", 
              fillOpacity: 0.15,
              weight: 1,
              dashArray: "4, 4"
            }}
          >
            <Popup>
              <div className="font-sans text-sm">
                <p className="font-bold text-natural-accent">{d.type} DISRUPTION</p>
                <p className="font-medium">{d.location.place}</p>
                <p className="text-xs text-natural-muted">{d.location.lat.toFixed(4)}, {d.location.lng.toFixed(4)}</p>
                <p className="mt-1">Severity: {d.severity}/10</p>
              </div>
            </Popup>
          </Circle>
        ))}

        {truckPos && (
          <Marker position={truckPos}>
            <Popup>
              <div className="text-center font-sans">
                <p className="font-bold">Fleet Vehicle #TR-0812</p>
                <p className="text-xs">Cargo: High-Value Electronics</p>
              </div>
            </Popup>
          </Marker>
        )}
        
        {truckPos && <ChangeView center={truckPos} />}
      </MapContainer>

      {/* Map Interaction Toolbar */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 hidden group-hover:flex items-center gap-2 bg-white/90 backdrop-blur px-3 py-1.5 rounded-full shadow-lg border border-natural-border animate-in fade-in slide-in-from-top-2">
        <span className="w-2 h-2 bg-natural-primary rounded-full animate-pulse" />
        <span className="text-[10px] font-bold uppercase text-natural-primary">Interactive Mode: Click to set Nodes</span>
      </div>
      
      {/* Legend Override */}
      <div className="absolute bottom-4 right-4 z-10 bg-white/90 backdrop-blur-sm p-3 rounded-lg shadow-lg border border-natural-border flex flex-col gap-2 pointer-events-none">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-natural-primary" />
          <span className="text-[10px] font-bold uppercase">Optimized Route</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-natural-secondary" />
          <span className="text-[10px] font-bold uppercase">Alternative</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-natural-accent border border-dashed border-white" />
          <span className="text-[10px] font-bold uppercase">High Risk Zone</span>
        </div>
      </div>
    </div>
  );
};
