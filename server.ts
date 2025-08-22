import express, { Request, Response } from "express";
import cors from "cors";
import { URL } from "node:url";
import { fetch, Headers } from "undici";
import { Readable } from "node:stream";

const app = express();

// --- CORS ---
app.use(cors({
    origin: (_origin, cb) => cb(null, true),
    credentials: false,
    methods: ["GET","POST","PUT","PATCH","DELETE","OPTIONS"],
    allowedHeaders: ["*"],
    exposedHeaders: ["*"],
}));

// --- Healthcheck ---
app.get("/health", (_: Request, res: Response) => res.json({ ok: true }));

// --- Разрешённые хосты ---
const DEFAULT_ALLOWED_HOSTS = new Set([
    "identitytoolkit.googleapis.com",
    "securetoken.googleapis.com",
    "firestore.googleapis.com",
    "firebasestorage.googleapis.com",
    "storage.googleapis.com",
    "firebaseinstallations.googleapis.com",
    "firebase-iid.googleapis.com",
    "iid.googleapis.com",
    "fcmregistrations.googleapis.com",
    "fcm.googleapis.com",
    "www.googleapis.com",
    "oauth2.googleapis.com",
]);

const ALLOWED_HOSTS = process.env.ALLOWED_HOSTS
    ? new Set(process.env.ALLOWED_HOSTS.split(",").map(s => s.trim()).filter(Boolean))
    : DEFAULT_ALLOWED_HOSTS;

// --- Хоп-бай-хоп заголовки ---
const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
]);

// --- OPTIONS (preflight) ---
app.options("/proxy", (_req, res) => res.sendStatus(204));

// --- Проксирование запроса ---
app.all("/proxy", async (req: Request, res: Response) => {
    try {
        const rawUrl = req.query.url;
        if (!rawUrl || typeof rawUrl !== "string")
            return res.status(400).json({ error: "Missing ?url=" });

        const target = new URL(rawUrl);
        const hostname = target.hostname + (target.port ? `:${target.port}` : "");
        if (!ALLOWED_HOSTS.has(hostname))
            return res.status(403).json({ error: `Host not allowed: ${hostname}` });

        const method = req.method;

        // --- Заголовки запроса ---
        const outHeaders = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
            const key = k.toLowerCase();
            if (HOP_BY_HOP.has(key) || ["host","origin","referer"].includes(key)) continue;
            const value = Array.isArray(v) ? v.join(", ") : String(v);
            if (value !== "undefined") outHeaders.set(key, value);
        }

        // --- Тело запроса ---
        const hasBody = !["GET", "HEAD"].includes(method.toUpperCase());
        const body = hasBody ? Readable.toWeb(req) : undefined;

        // --- Fetch к upstream ---
        const upstream = await fetch(target, {
            method,
            headers: outHeaders,
            ...(body ? { body, duplex: "half" } : {}),
        });

        // --- Статус и заголовки ответа ---
        res.status(upstream.status);
        upstream.headers.forEach((value, key) => {
            const k = key.toLowerCase();
            if (HOP_BY_HOP.has(k) || k === "set-cookie" || k === "content-encoding") return;
            res.setHeader(key, value);
        });

        // --- CORS заголовки ---
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Expose-Headers", "*");

        // --- Проксирование тела напрямую ---
        if (!upstream.body) return res.end();
        Readable.fromWeb(upstream.body as any).pipe(res);

    } catch (err: any) {
        console.error(err);
        res.status(502).json({ error: "Bad gateway", details: String(err?.message || err) });
    }
});

// --- Запуск сервера ---
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
    console.log(`🔗 Proxy listening on :${PORT}`);
    console.log(`Allowed hosts: ${[...ALLOWED_HOSTS].join(", ")}`);
});
