require("dotenv").config();
const express = require("express");
const app = express();

const fs = require("fs");
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
} = require("discord.js");
const axios = require("axios");

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

const API_BASE = "https://api.sellauth.com/v1";
const POSTED_FILE = "./posted_restocks.json";

const {
  DISCORD_TOKEN,
  SELLAUTH_API_KEY,
  SELLAUTH_SHOP_ID,
  HISTORY_CHANNEL_ID,
  FEEDBACK_CHANNEL_ID,
  RESTOCK_CHANNEL_ID,
  SHOP_LINK,
  PING_ROLE_ID,
} = process.env;

let knownOrders = new Set();
let knownFeedbacks = new Set();
let knownProducts = new Map();
let recentRestocks = new Map();

let alreadyPostedRestocks = new Set();

if (fs.existsSync(POSTED_FILE)) {
  alreadyPostedRestocks = new Set(JSON.parse(fs.readFileSync(POSTED_FILE, "utf8")));
}

function savePostedRestocks() {
  fs.writeFileSync(POSTED_FILE, JSON.stringify([...alreadyPostedRestocks], null, 2));
}

async function apiGet(url) {
  const res = await axios.get(`${API_BASE}${url}`, {
    headers: {
      Authorization: `Bearer ${SELLAUTH_API_KEY}`,
      Accept: "application/json",
    },
  });

  return res.data.data || res.data;
}

async function sendEmbed(channelId, embed, components = []) {
  const channel = await client.channels.fetch(channelId);
  if (!channel) return;
  await channel.send({ embeds: [embed], components });
}

function getStock(product) {
  return product.stock ?? product.quantity ?? product.variants?.[0]?.stock ?? 0;
}

function getPrice(product) {
  return product.price ?? product.variants?.[0]?.price ?? "Unbekannt";
}

function getImage(product) {
  return (
    product.image ||
    product.image_url ||
    product.thumbnail ||
    product.thumbnail_url ||
    product.cover ||
    product.cover_url ||
    product.images?.[0]?.url ||
    product.images?.[0] ||
    product.media?.[0]?.url ||
    null
  );
}

function getProductLink(product) {
  if (product.url) return product.url;
  if (product.slug) return `${SHOP_LINK}/product/${product.slug}`;
  if (product.id) return `${SHOP_LINK}/product/${product.id}`;
  return SHOP_LINK;
}

async function checkOrders() {
  try {
    const orders = await apiGet(`/shops/${SELLAUTH_SHOP_ID}/invoices`);

    for (const order of orders) {
      if (knownOrders.has(order.id)) continue;

const status = String(
  order.status ||
  order.state ||
  order.payment_status ||
  order.status_label ||
  ""
).toLowerCase();

if (
  !status.includes("completed") &&
  !status.includes("complete") &&
  !status.includes("paid") &&
  !status.includes("processed") &&
  !status.includes("delivered")
) {
  continue;
}

knownOrders.add(order.id);

      const productName =
        order.items?.[0]?.product?.name ||
        order.items?.[0]?.name ||
        "Unbekanntes Produkt";

      const price = order.total || order.price || order.amount || "Unbekannt";
      const method =
        order.gateway ||
        order.payment_method ||
        order.crypto_currency ||
        "Unbekannt";

      const embed = new EmbedBuilder()
        .setTitle("ORDER COMPLETED")
        .setColor(0xd946ef)
        .setDescription(`1x **${productName}**`)
        .addFields(
          { name: "📦 Products", value: "1" },
          { name: "💸 Total Price", value: `${price} EUR` },
          { name: "💳 Method", value: `${method}` },
          { name: "🔐 Order ID", value: `${order.id}` }
        )
        .setTimestamp();

      await sendEmbed(HISTORY_CHANNEL_ID, embed);
    }
  } catch (err) {
    console.log("Order Fehler:", err.response?.data || err.message);
  }
}

async function checkFeedbacks() {
  try {
    const feedbacks = await apiGet(`/shops/${SELLAUTH_SHOP_ID}/feedbacks`);

    for (const feedback of feedbacks) {
      if (knownFeedbacks.has(feedback.id)) continue;
      knownFeedbacks.add(feedback.id);

      const rating = Number(feedback.rating || 5);
      const stars = "⭐".repeat(rating);

      const item =
        feedback.product?.name ||
        feedback.invoice?.items?.[0]?.product?.name ||
        "Unbekanntes Produkt";

      const text = feedback.message || feedback.feedback || "Kein Feedback";

      const embed = new EmbedBuilder()
        .setTitle("New Feedback")
        .setColor(0x22c55e)
        .setDescription("You have just received a new feedback on Tyler's Shop!")
        .addFields(
          { name: "Rating", value: stars },
          { name: "Feedback", value: text },
          { name: "Items", value: item }
        )
        .setTimestamp();

      await sendEmbed(FEEDBACK_CHANNEL_ID, embed);
    }
  } catch (err) {
    console.log("Feedback Fehler:", err.response?.data || err.message);
  }
}

async function checkProducts() {
  try {
    const products = await apiGet(`/shops/${SELLAUTH_SHOP_ID}/products`);

    for (const product of products) {
      const productId = String(product.id);
      const oldStock = knownProducts.get(productId);
      const stock = getStock(product);

      knownProducts.set(productId, stock);

      // Beim ersten Start nichts senden
      if (oldStock === undefined) continue;

    // Nur posten wenn Stock höher geworden ist
if (Number(stock) <= Number(oldStock)) continue;

// Schutz: nicht mehrfach direkt hintereinander posten
const lastRestock = recentRestocks.get(productId);

if (lastRestock && Date.now() - lastRestock < 15000) {
  continue;
}

recentRestocks.set(productId, Date.now());

      const name = product.name || "Unbekanntes Produkt";
      const price = getPrice(product);
      const image = getImage(product);
      const productLink = getProductLink(product);

      const embed = new EmbedBuilder()
        .setTitle(`${name} Restocked`)
        .setColor(0x22c55e)
        .setDescription(
          `Our product **${name}** has just been restocked!\n\n[Buy Now](${productLink})`
        )
        .addFields(
          { name: "Price", value: `€${price}`, inline: true },
          { name: "Stock", value: `${stock}`, inline: true }
        )
        .setTimestamp();

      if (image) embed.setImage(image);

      const button = new ButtonBuilder()
        .setLabel("Buy Now")
        .setStyle(ButtonStyle.Link)
        .setURL(productLink);

      const row = new ActionRowBuilder().addComponents(button);

      const channel = await client.channels.fetch(RESTOCK_CHANNEL_ID);

      await channel.send({
        content: `<@&${PING_ROLE_ID}>\n${productLink}`,
        embeds: [embed],
        components: [row],
        allowedMentions: {
          roles: [PING_ROLE_ID],
        },
      });
    }
  } catch (err) {
    console.log("Product Fehler:", err.response?.data || err.message);
  }
}

client.once("clientReady", async () => {
  console.log(`Bot online als ${client.user.tag}`);

  await checkOrders();
  await checkFeedbacks();
  await checkProducts();

  setInterval(checkOrders, 30000);
  setInterval(checkFeedbacks, 30000);
  setInterval(checkProducts, 30000);
});

app.get("/", (req, res) => {
  res.send("Bot läuft!");
});

app.listen(process.env.PORT || 3000, () => {
  console.log("Webserver aktiv");
});
client.login(DISCORD_TOKEN);
