// ==========================================
// AI PERSONAL COMMAND CENTER SERVER
// ==========================================

import express from "express";
import dotenv from "dotenv";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import OpenAI from "openai";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";

const MAX_COMMAND_LENGTH = 2000;
const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_MESSAGE_LENGTH = 2000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");

if (!process.env.OPENAI_API_KEY) {
    console.error("Missing OPENAI_API_KEY environment variable.");
    process.exit(1);
}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Railway sits behind a proxy; needed so rate limiting sees the real client IP.
app.set("trust proxy", 1);
app.disable("x-powered-by");

// SECURITY HEADERS (CSP, no sniffing, etc.)
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'"],
                styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
                fontSrc: ["'self'", "https://fonts.gstatic.com"],
                imgSrc: ["'self'", "data:"],
                connectSrc: ["'self'"],
                objectSrc: ["'none'"],
                frameAncestors: ["'none'"]
            }
        }
    })
);

// Small body limit: this API only needs short text.
app.use(express.json({ limit: "20kb" }));

// SERVE FRONTEND (only the public/ folder)
app.use(express.static(PUBLIC_DIR));

app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.get("/api/health", (req, res) => {
    res.json({ success: true, message: "AI Command Center backend is running." });
});

// RATE LIMIT FOR THE (PAID) AI ENDPOINT
const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30, // 30 AI requests per IP per 15 minutes
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: "Too many requests. Please try again later." }
});

// AI ENDPOINT
app.post("/api/ai", aiLimiter, async (req, res) => {
    try {
        const command = String(req.body?.command ?? "").trim();

        if (!command) {
            return res.status(400).json({ success: false, error: "Command is required." });
        }

        if (command.length > MAX_COMMAND_LENGTH) {
            return res.status(400).json({
                success: false,
                error: "Command is too long (max " + MAX_COMMAND_LENGTH + " characters)."
            });
        }

        const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];

        // Never trust the client's history: strict shape, capped size.
        const history = incoming
            .slice(-MAX_HISTORY_MESSAGES)
            .filter((m) => m && typeof m.message === "string")
            .map((m) => ({
                role: m.type === "user" ? "user" : "assistant",
                content: m.message.slice(0, MAX_HISTORY_MESSAGE_LENGTH)
            }));

        const response = await openai.responses.create({
            model: MODEL,
            input: [
                {
                    role: "system",
                    content:
                        "You are the AI assistant for a Personal Command Center. Answer naturally, clearly, and briefly. Use the conversation history when relevant. If the user asks a normal conversational question, answer it normally."
                },
                ...history,
                { role: "user", content: command }
            ]
        });

        return res.json({ success: true, output: response.output_text });
    } catch (error) {
        // Full details stay in server logs only.
        console.error("OpenAI API error:", {
            status: error?.status,
            code: error?.code,
            type: error?.type,
            message: error?.message
        });

        // Generic message to the browser: never leak upstream error text.
        const status = error?.status === 429 ? 429 : 500;
        return res.status(status).json({
            success: false,
            error:
                status === 429
                    ? "The AI service is busy. Please try again shortly."
                    : "AI request failed. Please try again."
        });
    }
});

app.use("/api", (req, res) => {
    res.status(404).json({ success: false, error: "Not found." });
});

app.listen(PORT, () => {
    console.log("AI Command Center server running on port " + PORT);
});
