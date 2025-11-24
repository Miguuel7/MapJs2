const defaultLatLng = [-30.0331, -51.2302];
const GTFS_ZIP_URL =
    "https://dadosabertos.poa.br/dataset/1fe9c2c1-9fbe-48ea-841b-61e30597ecd6/resource/b3bce61f-78ee-49eb-be57-6236d82bd5e0/download/arquivo-gtfs.zip";
const CITY_BIKES_URL = "https://api.citybik.es/v2/networks/bikepoa";
const OVERPASS_API = "https://overpass-api.de/api/interpreter";
const MAX_STOPS_RENDERED = 800;

let map;
let userLocation = L.latLng(defaultLatLng[0], defaultLatLng[1]);
let userMarker;
let radiusCircle;
let stopsCluster;
let bikeCluster;
let searchRadius = 800;
let gtfsStopsCache = null;
let gtfsMetadata = null;
let bikeStationsCache = null;
let bikeLastFetched = 0;

const loadingEl = document.getElementById("loading");
const loadingMessageEl = document.getElementById("loading-message");

const layerVisibility = {
    stops: true,
    bikes: true,
};

const debounce = (fn, delay = 300) => {
    let timeout;
    return (...args) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => fn(...args), delay);
    };
};

init();

function init() {
    map = L.map("map", { zoomControl: false }).setView(userLocation, 13);

    L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        {
            attribution:
                "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
            maxZoom: 19,
        },
    ).addTo(map);

    L.control.zoom({ position: "bottomright" }).addTo(map);

    addCenterControl();
    addRadiusControl();
    addFilterControl();

    map.on("locationfound", handleLocationFound);
    map.on("locationerror", handleLocationError);

    requestUserLocation();
}

function requestUserLocation() {
    map.locate({
        setView: true,
        maxZoom: 16,
        enableHighAccuracy: true,
        timeout: 12000,
    });
}

function handleLocationFound(e) {
    userLocation = e.latlng;
    updateUserMarker(userLocation, true);
    fetchStops(userLocation, searchRadius);
    fetchBikeStations();
}

function handleLocationError() {
    alert("Localização negada. Utilizando Porto Alegre (Centro).");
    userLocation = L.latLng(defaultLatLng[0], defaultLatLng[1]);
    map.setView(userLocation, 13);
    updateUserMarker(userLocation, false);
    fetchStops(userLocation, searchRadius);
    fetchBikeStations();
}

function updateUserMarker(latlng, panTo = false) {
    if (userMarker) {
        userMarker.setLatLng(latlng);
    } else {
        userMarker = L.marker(latlng, {
            icon: L.divIcon({
                className: "stop-marker user",
                html: "📍",
                iconSize: [32, 32],
            }),
        })
            .addTo(map)
            .bindPopup("Você está aqui");
    }

    if (!radiusCircle) {
        radiusCircle = L.circle(latlng, {
            radius: searchRadius,
            color: "#0ea5e9",
            fillColor: "#22d3ee",
            fillOpacity: 0.08,
        }).addTo(map);
    } else {
        radiusCircle.setLatLng(latlng);
    }
    radiusCircle.setRadius(searchRadius);

    if (panTo) {
        map.panTo(latlng);
    }
}

function addCenterControl() {
    const CenterControl = L.Control.extend({
        options: { position: "topleft" },
        onAdd() {
            const container = L.DomUtil.create(
                "div",
                "leaflet-control-custom leaflet-control-center",
            );
            const button = L.DomUtil.create("button", "", container);
            button.type = "button";
            button.title = "Voltar para minha posição";
            button.textContent = "◎";
            button.addEventListener("click", () => {
                if (userLocation) {
                    map.setView(userLocation, Math.max(map.getZoom(), 15));
                } else {
                    requestUserLocation();
                }
            });
            L.DomEvent.disableClickPropagation(container);
            return container;
        },
    });
    map.addControl(new CenterControl());
}

function addFilterControl() {
    const FilterControl = L.Control.extend({
        options: { position: "topright" },
        onAdd() {
            const container = L.DomUtil.create(
                "div",
                "leaflet-control-custom leaflet-control-filter",
            );
            container.innerHTML = `
                <strong>Mostrar camadas</strong>
                <label>
                    <span>Paradas oficiais</span>
                    <input type="checkbox" value="stops" checked />
                </label>
                <label>
                    <span>Bike Itaú</span>
                    <input type="checkbox" value="bikes" checked />
                </label>
            `;
            container.querySelectorAll("input").forEach((checkbox) => {
                checkbox.addEventListener("change", (event) => {
                    const { value, checked } = event.target;
                    layerVisibility[value] = checked;
                    applyLayerVisibility(value);
                });
            });
            L.DomEvent.disableClickPropagation(container);
            return container;
        },
    });
    map.addControl(new FilterControl());
}

function addRadiusControl() {
    const RadiusControl = L.Control.extend({
        options: { position: "topright" },
        onAdd() {
            const container = L.DomUtil.create(
                "div",
                "leaflet-control-custom leaflet-control-range",
            );
            container.innerHTML = `
                <label for="radius-input">
                    Raio de busca:
                    <strong id="radius-value">${searchRadius} m</strong>
                </label>
                <input id="radius-input" type="range" min="200" max="3000" step="100" value="${searchRadius}">
            `;
            const rangeInput = container.querySelector("#radius-input");
            const radiusValue = container.querySelector("#radius-value");

            const onRangeChange = debounce((value) => {
                searchRadius = Number(value);
                radiusValue.textContent = `${searchRadius} m`;
                if (radiusCircle) {
                    radiusCircle.setRadius(searchRadius);
                }
                if (userLocation) {
                    fetchStops(userLocation, searchRadius);
                }
            }, 250);

            rangeInput.addEventListener("input", (event) => {
                radiusValue.textContent = `${event.target.value} m`;
                onRangeChange(event.target.value);
            });

            L.DomEvent.disableClickPropagation(container);
            return container;
        },
    });
    map.addControl(new RadiusControl());
}

function applyLayerVisibility(layerKey) {
    if (layerKey === "stops" && stopsCluster) {
        if (layerVisibility.stops) {
            map.addLayer(stopsCluster);
        } else {
            map.removeLayer(stopsCluster);
        }
    }
    if (layerKey === "bikes" && bikeCluster) {
        if (layerVisibility.bikes) {
            map.addLayer(bikeCluster);
        } else {
            map.removeLayer(bikeCluster);
        }
    }
}

async function fetchStops(latlng, radius) {
    showLoading(true, "Carregando paradas oficiais da EPTC...");
    try {
        const [officialStops, railExtras] = await Promise.all([
            loadGtfsStops(),
            fetchRailExtras(latlng, radius),
        ]);

        const enrichedStops = officialStops
            .map((stop) => ({
                ...stop,
                distance: getDistanceInMeters(latlng.lat, latlng.lng, stop.lat, stop.lng),
            }))
            .filter((stop) => stop.distance <= radius)
            .sort((a, b) => a.distance - b.distance)
            .slice(0, MAX_STOPS_RENDERED);

        const combined = [...enrichedStops, ...railExtras];
        renderStops(combined);
    } catch (error) {
        console.error("Erro ao carregar paradas:", error);
        alert("Não foi possível carregar os dados oficiais no momento.");
    } finally {
        showLoading(false);
    }
}

async function loadGtfsStops() {
    if (gtfsStopsCache) {
        return gtfsStopsCache;
    }

    showLoading(true, "Baixando GTFS oficial da prefeitura...");

    const response = await fetch(GTFS_ZIP_URL);
    if (!response.ok) {
        throw new Error("Falha ao baixar GTFS");
    }

    const arrayBuffer = await response.arrayBuffer();
    const zippedData = new Uint8Array(arrayBuffer);
    const unzipResult = fflate.unzipSync(zippedData);
    const stopsFile =
        unzipResult["stops.txt"] || unzipResult["stops.csv"] || unzipResult["stops"] || null;

    if (!stopsFile) {
        throw new Error("Arquivo stops.txt não encontrado no GTFS");
    }

    const stopsText = new TextDecoder("utf-8").decode(stopsFile);
    const parsed = Papa.parse(stopsText, {
        header: true,
        dynamicTyping: true,
        skipEmptyLines: true,
    });

    gtfsMetadata = {
        rows: parsed.data.length,
        generatedAt: new Date().toISOString(),
    };

    gtfsStopsCache = parsed.data
        .filter((row) => row.stop_lat && row.stop_lon)
        .map((row) => ({
            id: row.stop_id,
            code: row.stop_code,
            name: row.stop_name,
            lat: Number(row.stop_lat),
            lng: Number(row.stop_lon),
            zone: row.zone_id,
            type: deriveStopType(row),
            source: "Dados Abertos (GTFS)",
        }));

    return gtfsStopsCache;
}

function deriveStopType(row) {
    const stopName = row.stop_name || "";
    if (
        row.location_type === 1 ||
        /trensurb|trem|metro|subway/i.test(stopName)
    ) {
        return "trensurb";
    }
    return "bus";
}

async function fetchRailExtras(latlng, radius) {
    const query = `
        [out:json][timeout:50];
        (
            node[railway=station](around:${radius},${latlng.lat},${latlng.lng});
            node[public_transport=station][subway=yes](around:${radius},${latlng.lat},${latlng.lng});
            node[railway=subway_entrance](around:${radius},${latlng.lat},${latlng.lng});
        );
        out;
    `;

    try {
        const response = await fetch(
            `${OVERPASS_API}?data=${encodeURIComponent(query.trim())}`,
        );
        if (!response.ok) {
            throw new Error("Overpass falhou");
        }
        const data = await response.json();
        return (data.elements || []).map((element) => ({
            id: element.id,
            name: element.tags?.name || "Estação sem nome",
            lat: element.lat,
            lng: element.lon,
            type: "trensurb",
            source: "OpenStreetMap",
            distance: getDistanceInMeters(
                latlng.lat,
                latlng.lng,
                element.lat,
                element.lon,
            ),
        }));
    } catch (error) {
        console.warn("Falha ao consultar Overpass:", error);
        return [];
    }
}

function renderStops(stops) {
    if (stopsCluster) {
        map.removeLayer(stopsCluster);
    }

    stopsCluster = L.markerClusterGroup({
        disableClusteringAtZoom: 17,
        spiderfyOnMaxZoom: false,
        showCoverageOnHover: false,
    });

    stops.forEach((stop) => {
        const marker = L.marker([stop.lat, stop.lng], {
            icon: L.divIcon({
                className: `stop-marker ${stop.type ?? "bus"}`,
                html: stopIcon(stop.type),
                iconSize: [34, 34],
            }),
        });

        const popup = `
            <strong>${stop.name}</strong><br/>
            ${stop.code ? `Código: <b>${stop.code}</b><br/>` : ""}
            ${stop.distance ? `Distância: ${stop.distance.toFixed(0)} m<br/>` : ""}
            Fonte: ${stop.source || "Desconhecida"}
        `;

        marker.bindPopup(popup);
        stopsCluster.addLayer(marker);
    });

    if (layerVisibility.stops) {
        map.addLayer(stopsCluster);
    }
}

function stopIcon(type = "bus") {
    if (type === "trensurb") {
        return `<i class="fa-solid fa-train-subway marker-icon" aria-hidden="true"></i>`;
    }
    return `<i class="fa-solid fa-bus-simple marker-icon" aria-hidden="true"></i>`;
}

async function fetchBikeStations(force = false) {
    const now = Date.now();
    if (!force && bikeStationsCache && now - bikeLastFetched < 120000) {
        renderBikeStations(bikeStationsCache);
        return;
    }

    showLoading(true, "Buscando estações Bike Itaú...");
    try {
        const response = await fetch(CITY_BIKES_URL);
        if (!response.ok) {
            throw new Error("CityBikes indisponível");
        }
        const data = await response.json();
        bikeStationsCache = data.network?.stations || [];
        bikeLastFetched = now;
        renderBikeStations(bikeStationsCache);
    } catch (error) {
        console.error("Erro ao carregar bikes:", error);
        alert("Não foi possível atualizar as estações Bike Itaú.");
    } finally {
        showLoading(false);
    }
}

function renderBikeStations(stations) {
    if (bikeCluster) {
        map.removeLayer(bikeCluster);
    }

    bikeCluster = L.markerClusterGroup({
        disableClusteringAtZoom: 16,
        spiderfyOnMaxZoom: false,
        showCoverageOnHover: false,
    });

    stations.forEach((station) => {
        const marker = L.marker([station.latitude, station.longitude], {
            icon: L.divIcon({
                className: "bike-marker",
                html: `
                    <i class="fa-solid fa-bicycle bike-icon" aria-hidden="true"></i>
                    <span class="bike-count">${station.free_bikes ?? 0}</span>
                `,
                iconAnchor: [20, 20],
            }),
        });

        const popup = `
            <strong>${station.name}</strong><br/>
            Bicicletas disponíveis: <b>${station.free_bikes ?? 0}</b><br/>
            Vagas livres: <b>${station.empty_slots ?? 0}</b><br/>
            Atualizado: ${formatTimestamp(station.timestamp)}
        `;

        marker.bindPopup(popup);
        bikeCluster.addLayer(marker);
    });

    if (layerVisibility.bikes) {
        map.addLayer(bikeCluster);
    }
}

function formatTimestamp(ts) {
    if (!ts) return "sem informação";
    try {
        return new Date(ts).toLocaleString("pt-BR", {
            hour12: false,
        });
    } catch (error) {
        return ts;
    }
}

function getDistanceInMeters(lat1, lon1, lat2, lon2) {
    const R = 6371e3;
    const φ1 = (lat1 * Math.PI) / 180;
    const φ2 = (lat2 * Math.PI) / 180;
    const Δφ = ((lat2 - lat1) * Math.PI) / 180;
    const Δλ = ((lon2 - lon1) * Math.PI) / 180;

    const a =
        Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
}

function showLoading(show, message) {
    if (!loadingEl || !loadingMessageEl) return;
    if (message) {
        loadingMessageEl.textContent = message;
    }
    loadingEl.classList.toggle("hidden", !show);
}

