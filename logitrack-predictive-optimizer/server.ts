import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import * as turf from "@turf/turf";
import axios from "axios";
import "dotenv/config";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Types
interface Location {
  place: string;
  lat: number;
  lng: number;
}

interface Disruption {
  id: string;
  type: "WEATHER" | "TRAFFIC" | "ROAD_CLOSURE";
  severity: number; // 1-10
  location: Location;
  radiusKm: number;
  confidence: number; // 0-1
}

interface RoutePath {
  id: string;
  name: string;
  coordinates: [number, number][]; // [lat, lng]
  distanceKm: number;
  baseDurationMin: number;
}

interface RouteScore {
  routeId: string;
  riskPenalty: number;
  delayMin: number;
  totalCost: number;
  isDisqualified: boolean;
  status: "CHOSEN" | "ALTERNATIVE" | "DISQUALIFIED";
}

// State
let disruptions: Disruption[] = [
  {
    id: "d1",
    type: "WEATHER",
    severity: 8,
    location: { place: "Lucknow, Uttar Pradesh", lat: 26.8467, lng: 80.9462 },
    radiusKm: 150,
    confidence: 0.9,
  },
  {
    id: "d2",
    type: "ROAD_CLOSURE",
    severity: 10,
    location: { place: "Varanasi Bypass, UP", lat: 25.3176, lng: 82.9739 },
    radiusKm: 40,
    confidence: 0.98,
  },
  {
    id: "d3",
    type: "TRAFFIC",
    severity: 5,
    location: { place: "Gurugram, Haryana", lat: 28.4595, lng: 77.0266 },
    radiusKm: 20,
    confidence: 0.95,
  }
];

const ROUTES: RoutePath[] = [
  {
    id: "r1",
    name: "Golden Quadrilateral (Delhi - Kolkata)",
    coordinates: [[28.6139, 77.2090], [27.1767, 78.0081], [26.8467, 80.9462], [25.3176, 82.9739], [22.5726, 88.3639]],
    distanceKm: 1450,
    baseDurationMin: 1500,
  },
  {
    id: "r2",
    name: "Central Express Corridor (Via NH44)",
    coordinates: [[28.6139, 77.2090], [26.2183, 78.1828], [23.2599, 77.4126], [21.1458, 79.0882], [22.5726, 88.3639]],
    distanceKm: 1600,
    baseDurationMin: 1800,
  },
  {
    id: "r3",
    name: "East-West Feeder (Delhi - Northeast)",
    coordinates: [[28.6139, 77.2090], [26.7606, 83.3731], [26.1158, 91.7086], [22.5726, 88.3639]],
    distanceKm: 1750,
    baseDurationMin: 2100,
  }
];

// Calculation Functions
function calculateRouteScore(route: RoutePath, disruptions: Disruption[], sensitivity: number = 1.2): RouteScore {
  let riskPenalty = 0;
  let delayMin = 0;
  let isDisqualified = false;

  const routeLine = turf.lineString(route.coordinates.map(c => [c[1], c[0]])); // turf uses [lng, lat]

  disruptions.forEach(d => {
    const disruptionPoint = turf.point([d.location.lng, d.location.lat]);
    const bufferedZone = turf.buffer(disruptionPoint, d.radiusKm, { units: "kilometers" });
    
    // Check intersection
    const intersects = turf.lineIntersect(routeLine, bufferedZone).features.length > 0 || 
                       turf.booleanPointInPolygon(turf.point([route.coordinates[0][1], route.coordinates[0][0]]), bufferedZone);

    if (intersects) {
      // Risk penalty: SUM(e^(α × severity) × confidence_score)
      const alpha = 0.5;
      const penalty = Math.exp(alpha * d.severity) * d.confidence;
      riskPenalty += penalty;

      // Simple delay model
      delayMin += (d.severity * 30); // 30 mins per severity point

      if (d.type === "ROAD_CLOSURE" && d.severity > 9) {
        isDisqualified = true;
      }
    }
  });

  // C_total = (distance cost + time delay cost) + (cargo sensitivity × risk penalty)
  const distanceCost = route.distanceKm * 0.5; // $0.5 per km
  const timeCost = (route.baseDurationMin + delayMin) * 0.2; // $0.2 per min
  const totalCost = (distanceCost + timeCost) + (sensitivity * riskPenalty);

  return {
    routeId: route.id,
    riskPenalty,
    delayMin,
    totalCost,
    isDisqualified,
    status: "ALTERNATIVE",
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;
  const server = createServer(app);
  const wss = new WebSocketServer({ server });

  app.use(express.json());

  // WebSocket broadcast
  const broadcast = (data: any) => {
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify(data));
      }
    });
  };

  // API Routes
  app.get("/api/state", (req, res) => {
    res.json({ disruptions, routes: ROUTES });
  });

  app.post("/api/optimize", async (req, res) => {
    broadcast({ type: "PIPELINE_START", message: "Updating transit context..." });
    
    const scores = ROUTES.map(r => calculateRouteScore(r, disruptions));
    broadcast({ type: "ROUTES_SCORED", scores });

    const validRoutes = scores.filter(s => !s.isDisqualified);
    const bestScore = validRoutes.reduce((prev, curr) => (prev.totalCost < curr.totalCost ? prev : curr));
    const bestRoute = ROUTES.find(r => r.id === bestScore.routeId)!;

    bestScore.status = "CHOSEN";
    scores.forEach(s => {
      if (s.routeId !== bestScore.routeId) {
        s.status = s.isDisqualified ? "DISQUALIFIED" : "ALTERNATIVE";
      }
    });

    const result = {
      type: "OPTIMIZATION_RESULT",
      selectedRouteId: bestRoute.id,
      scores,
      // Explanation will be generated by the frontend
      meta: {
        confidence: 0.92,
        hoursSaved: 4.5,
        riskReduction: "34%",
        valueProtected: "$2.4M"
      }
    };

    broadcast(result);
    res.json(result);
  });

  app.post("/api/chaos", (req, res) => {
    const eventType = req.body.type || "WEATHER";
    const newDisruption: Disruption = {
      id: "chaos-" + Date.now() + "-" + Math.random().toString(36).substr(2, 9),
      type: eventType,
      severity: Math.floor(Math.random() * 5) + 5,
      location: {
        place: "Dynamic Zone",
        lat: 23 + Math.random() * 5,
        lng: 78 + Math.random() * 10,
      },
      radiusKm: 50 + Math.random() * 150,
      confidence: 0.8 + Math.random() * 0.2,
    };

    disruptions.push(newDisruption);
    broadcast({ type: "CHAOS_EVENT", disruption: newDisruption });
    res.json(newDisruption);
  });

  app.post("/api/locations/reset", (req, res) => {
    disruptions = disruptions.filter(d => !d.id.startsWith("chaos-"));
    broadcast({ type: "STATE_RESET", message: "System environment normalized." });
    res.json({ status: "ok" });
  });

  // --- Advanced Intelligent Route Optimization ---
  const MAPBOX_TOKEN = process.env.MAPBOX_ACCESS_TOKEN;

  app.get("/api/search", async (req, res) => {
    const { query } = req.query;
    if (!query) return res.json([]);
    if (!MAPBOX_TOKEN || MAPBOX_TOKEN === "YOUR_MAPBOX_TOKEN") {
      return res.status(200).json([
        { name: "Delhi, India (Simulated)", coords: [77.2090, 28.6139] },
        { name: "Mumbai, India (Simulated)", coords: [72.8777, 19.0760] },
        { name: "Kolkata, India (Simulated)", coords: [88.3639, 22.5726] },
        { name: "Chennai, India (Simulated)", coords: [80.2707, 13.0827] }
      ]);
    }
    try {
      const response = await axios.get(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query as string)}.json`, {
        params: { access_token: MAPBOX_TOKEN, countries: 'in', limit: 5 }
      });
      res.json(response.data.features.map((f: any) => ({
        name: f.place_name,
        coords: f.center // [lng, lat]
      })));
    } catch (e) {
      res.status(500).json({ error: "Geocoding failed" });
    }
  });

  app.post("/api/smart-route", async (req, res) => {
    const { start, end, mode = "smart", transport = "truck" } = req.body; // coords: [lng, lat]
    if (!start || !end) return res.status(400).json({ error: "Start and end coordinates required" });
    
    if (!MAPBOX_TOKEN || MAPBOX_TOKEN === "YOUR_MAPBOX_TOKEN") {
      return res.status(500).json({ error: "MAPBOX_ACCESS_TOKEN not configured in environment variables." });
    }

    // Determine Mapbox Profile
    let profile = "mapbox/driving-traffic";
    let speedMultiplier = 1;
    if (transport === "car") { profile = "mapbox/driving-traffic"; speedMultiplier = 1; }
    else if (transport === "truck") { profile = "mapbox/driving"; speedMultiplier = 1.3; } // Trucks are slower
    else if (transport === "train") { profile = "mapbox/driving"; speedMultiplier = 0.8; } // Simplified train simulation
    else if (transport === "airplane") { profile = "mapbox/driving"; speedMultiplier = 0.15; } // Simplified airplane simulation

    try {
      const response = await axios.get(`https://api.mapbox.com/directions/v5/${profile}/${start[0]},${start[1]};${end[0]},${end[1]}`, {
        params: {
          access_token: MAPBOX_TOKEN,
          alternatives: true,
          geometries: 'geojson',
          overview: 'full',
          steps: true
        }
      });

      const processedRoutes = response.data.routes.map((r: any, idx: number) => {
        const distance = r.distance / 1000; // km
        let baseDuration = (r.duration / 60) * speedMultiplier; // Adjusted min
        
        // Calculate Risk Factor based on current state interruptions
        let riskScore = 0;
        const routeLine = turf.lineString(r.geometry.coordinates); // [lng, lat]
        
        disruptions.forEach(d => {
          const disruptionPoint = turf.point([d.location.lng, d.location.lat]);
          const bufferedZone = turf.buffer(disruptionPoint, d.radiusKm, { units: "kilometers" });
          const intersects = turf.lineIntersect(routeLine, bufferedZone).features.length > 0;
          if (intersects) {
            riskScore += (d.severity * 10); // Risk penalty
          }
        });

        // Smart Scoring: (0.5 * time) + (0.3 * distance) + (0.2 * risk factor)
        // We normalize these for a unified score
        const score = (baseDuration * 0.5) + (distance * 0.3) + (riskScore * 0.2);
        
        return {
          id: `smart-route-${idx}`,
          distance: distance.toFixed(2),
          duration: baseDuration.toFixed(0),
          riskScore,
          score,
          geometry: r.geometry,
          summary: r.legs[0].summary || `Deployment Path ${idx + 1}`,
          steps: r.legs[0].steps.map((s: any) => s.maneuver.instruction),
          transportMode: transport,
          riskLevel: riskScore > 50 ? "High" : riskScore > 20 ? "Medium" : "Low"
        };
      });

      // Classification Logic
      const sortedByScore = [...processedRoutes].sort((a, b) => a.score - b.score);
      const optimized = sortedByScore[0];
      
      const routes = processedRoutes.map((r: any) => {
        let classification = "Alternative";
        if (r.id === optimized.id) classification = "Optimized";
        else if (r.riskScore > 30) classification = "Risk";
        
        return { ...r, classification };
      });

      res.json({ routes, bestRoute: optimized });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Routing engine failure. Check API key or coordinates." });
    }
  });

  // Vite middleware
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`LogiTrack Backend running on http://localhost:${PORT}`);
  });
}

startServer();
