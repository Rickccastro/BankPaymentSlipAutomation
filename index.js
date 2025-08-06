const puppeteer = require("puppeteer");
const Tesseract = require("tesseract.js");
const fs = require("fs");
const qrcode = require("qrcode-terminal");
const {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
} = require("@whiskeysockets/baileys");
const { Boom } = require("@hapi/boom");
const P = require("pino");

const dotenv = require('dotenv');
const path = require('path');

const enviroment = process.env.NODE_ENV || 'production';
const envPath = path.resolve(__dirname, `.env.${enviroment}`);
dotenv.config({ path: envPath });


async function startWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState("auth_info");
  const { version } = await fetchLatestBaileysVersion();

  return new Promise((resolve, reject) => {
    const sock = makeWASocket({
      auth: state,
      version,
      logger: P({ level: "silent" }),
    });

    sock.ev.on("connection.update", (update) => {
      const { qr, connection, lastDisconnect } = update;

      if (qr) {
        console.log("📲 Novo QR recebido, escaneie com o WhatsApp:");
        qrcode.generate(qr, { small: true });
      }

      if (connection === "close") {
        const erro = lastDisconnect?.error;
        const code = erro instanceof Boom && erro.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        console.log(
          "🔌 conexão fechada. Reconectar?",
          shouldReconnect,
          "(código:",
          code,
          ")"
        );
        if (shouldReconnect) {
          startWhatsApp().then(resolve).catch(reject);
        } else {
          reject(new Error("Logout do WhatsApp detectado."));
        }
      } else if (connection === "open") {
        console.log("✅ Conectado com sucesso!");
        resolve(sock);
      }
    });

    sock.ev.on("creds.update", saveCreds);
  });
}

(async () => {
  // 1. Inicializa e espera a conexão do WhatsApp ficar pronta
  const sock = await startWhatsApp();
  // Envia mensagem de teste para garantir conexão
  const numero = "5571992907777@s.whatsapp.net";
  await sock.sendMessage(numero, { text: "🤖 Bot conectado e pronto!" });
  console.log("Mensagem de teste enviada!");

  // 2. Executa seu código Puppeteer para fazer login e pegar boleto
  const browser = await puppeteer.launch({ headless: false });
  const page = await browser.newPage();

  await page.goto(
    "https://novoportal.ucsal.br/FrameHTML/web/app/edu/PortalEducacional/login/",
    { waitUntil: "networkidle2" }
  );

  await page.type("#User", process.env.LOGIN_USER);
  await page.type("#Pass", process.env.LOGIN_PASS);
  await page.click('input[type="submit"]');
  await page.waitForNavigation({ waitUntil: "networkidle2" });

  await new Promise((r) => setTimeout(r, 10000));

  await page.goto(
    `https://novoportal.ucsal.br/FrameHTML/web/app/edu/PortalEducacional/${process.env.FINANCIAL_URL}`,
    { waitUntil: "networkidle2" }
  );

  await page.waitForSelector(".btn-extrato-financeiro-antigo", { visible: true });
  await page.click(".btn-extrato-financeiro-antigo");

  await page.waitForSelector(".div-Exibir-Relatorio img");

  const imageUrl = await page.$eval(".div-Exibir-Relatorio img", (img) => img.src);
  const imageResponse = await page.goto(imageUrl);

  const hoje = new Date();
  const dataFormatada =
    hoje.getFullYear().toString() +
    String(hoje.getMonth() + 1).padStart(2, "0") +
    String(hoje.getDate()).padStart(2, "0");

  const dir = path.join(__dirname, "boletos");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);

  const imagePath = path.join(dir, `boleto_${dataFormatada}.png`);
  fs.writeFileSync(imagePath, await imageResponse.buffer());

  console.log("✅ Imagem do boleto salva.");

  console.log("🔍 Lendo código de barras da imagem com OCR...");
  const result = await Tesseract.recognize(imagePath, "por", {
    logger: (m) => console.log(m.status, Math.round(m.progress * 100) + "%"),
  });

  const text = result.data.text;
  console.log("\n🔎 Texto OCR extraído:\n", text);

  const match = text.match(/\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}/);

  if (match) {
    const codigoDeBarras = match[0];
    const message = `📌 O código de barras do boleto é:\n${codigoDeBarras}`;
    const whatsappNumber = process.env.WHATSAPP_NUMBER + '@s.whatsapp.net';

    // 3. Envia mensagem APÓS a conexão estar garantida
    await sock.sendMessage(whatsappNumber, { text: message });
    console.log("📤 Mensagem enviada com sucesso!");
  } else {
    console.log("⚠️ Código de barras não identificado claramente.");
  }

  await browser.close();
  process.exit(0); 
})();
