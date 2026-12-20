'use strict';

/**
 * Универсальный Discord-бот-таймер.
 *
 * /setup в канале сервера — постит сообщение с кнопкой «Сделать таймер».
 * Клик по кнопке -> в ЛС открывается форма (время + название) -> бот
 * заводит таймер с живым сообщением-счётчиком и кнопкой отмены. Можно
 * держать сколько угодно таймеров одновременно — у каждого своё сообщение.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client, GatewayIntentBits, Partials, REST, Routes,
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  InteractionContextType,
} = require('discord.js');
const { parseDuration, formatDuration } = require('./duration');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;

if (!TOKEN || !CLIENT_ID) {
  console.error('Задайте DISCORD_TOKEN и CLIENT_ID в .env (скопируйте .env.example).');
  process.exit(1);
}

const DATA_DIR = path.join(__dirname, 'data');
const TIMERS_FILE = path.join(DATA_DIR, 'timers.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const PING_COUNT = 3;
const PING_GAP_MS = 3000;   // пауза между тремя сообщениями по окончании
const TICK_MS = 5000;       // как часто перерисовываем оставшееся время

// -------------------------------------------------------------- хранилище

function loadTimers() {
  if (!fs.existsSync(TIMERS_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(TIMERS_FILE, 'utf8'));
  } catch (e) {
    console.error('Не смог прочитать timers.json:', e.message);
    return [];
  }
}

function saveTimers() {
  fs.writeFileSync(TIMERS_FILE, JSON.stringify(timers, null, 2), 'utf8');
}

let timers = loadTimers(); // { id, userId, name, startedAt, endsAt, channelId, messageId }
const ticking = new Map();   // id -> setInterval handle
const finishing = new Map(); // id -> setTimeout handle

function removeTimer(id) {
  timers = timers.filter((t) => t.id !== id);
  saveTimers();
  clearInterval(ticking.get(id));
  ticking.delete(id);
  clearTimeout(finishing.get(id));
  finishing.delete(id);
}

// --------------------------------------------------------------- discord

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel, Partials.Message],
});

const CREATE_BUTTON_ID = 'create_timer';
const MODAL_ID = 'timer_modal';
const CANCEL_PREFIX = 'cancel_timer:';
const NEW_TIMER_BUTTON_ID = 'new_timer';

const setupEmbed = new EmbedBuilder()
  .setColor(0xff7a1a)
  .setTitle('Таймер')
  .setDescription('Жми кнопку — настроим таймер в личных сообщениях с ботом. Можно держать сразу несколько таймеров.');

const createRow = new ActionRowBuilder().addComponents(
  new ButtonBuilder()
    .setCustomId(CREATE_BUTTON_ID)
    .setLabel('Сделать таймер')
    .setStyle(ButtonStyle.Primary)
    .setEmoji('⏱️'),
);

function timerModal() {
  return new ModalBuilder()
    .setCustomId(MODAL_ID)
    .setTitle('Новый таймер')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('duration')
          .setLabel('Через сколько напомнить?')
          .setPlaceholder('90 (минуты), 1ч 30м, 45 мин, 2 часа 5 секунд')
          .setStyle(TextInputStyle.Short)
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('name')
          .setLabel('Название таймера')
          .setPlaceholder('Например: Патрули')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(80),
      ),
    );
}

// ------------------------------------------------------------- команды

const SETUP_COMMAND = new SlashCommandBuilder()
  .setName('setup')
  .setDescription('Опубликовать в этом канале кнопку «Сделать таймер»')
  .setDefaultMemberPermissions(0)
  .toJSON();

// Глобальная команда — доступна и на сервере, и прямо в ЛС с ботом, без
// захода на сервер и без кнопки.
const TIMER_COMMAND = new SlashCommandBuilder()
  .setName('timer')
  .setDescription('Завести новый таймер')
  .setContexts(
    InteractionContextType.Guild,
    InteractionContextType.BotDM,
    InteractionContextType.PrivateChannel,
  ) // везде — сервер, ЛС с ботом, групповые ЛС
  .toJSON();

async function registerCommandsForGuild(guildId) {
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guildId), { body: [SETUP_COMMAND] });
  } catch (e) {
    console.error(`Не смог зарегистрировать команду на сервере ${guildId}:`, e.message);
  }
}

async function registerGlobalCommands() {
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: [TIMER_COMMAND] });
  } catch (e) {
    console.error('Не смог зарегистрировать глобальную команду /timer:', e.message);
  }
}

client.once('ready', async () => {
  console.log(`Вошёл как ${client.user.tag}`);
  for (const [, guild] of client.guilds.cache) {
    await registerCommandsForGuild(guild.id);
  }
  await registerGlobalCommands();
  resumeAll();
});

client.on('guildCreate', (guild) => registerCommandsForGuild(guild.id));

// ------------------------------------------------------------- взаимодействия

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'setup') {
      return handleSetupCommand(interaction);
    }
    if (interaction.isChatInputCommand() && interaction.commandName === 'timer') {
      return interaction.showModal(timerModal());
    }
    if (interaction.isButton() && (interaction.customId === CREATE_BUTTON_ID || interaction.customId === NEW_TIMER_BUTTON_ID)) {
      return handleCreateButton(interaction);
    }
    if (interaction.isModalSubmit() && interaction.customId === MODAL_ID) {
      return handleModalSubmit(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith(CANCEL_PREFIX)) {
      return handleCancelButton(interaction);
    }
  } catch (e) {
    console.error('Ошибка обработки взаимодействия:', e);
  }
});

async function handleSetupCommand(interaction) {
  if (!interaction.memberPermissions?.has('ManageGuild')) {
    return interaction.reply({ content: 'Нужны права управления сервером.', ephemeral: true });
  }
  await interaction.channel.send({ embeds: [setupEmbed], components: [createRow] });
  return interaction.reply({ content: 'Готово.', ephemeral: true });
}

async function handleCreateButton(interaction) {
  await interaction.showModal(timerModal());
}

async function handleModalSubmit(interaction) {
  const rawDuration = interaction.fields.getTextInputValue('duration');
  const name = interaction.fields.getTextInputValue('name').trim() || 'Без названия';

  const ms = parseDuration(rawDuration);
  if (ms === null) {
    return interaction.reply({
      content: 'Не понял время. Попробуй ещё раз — например «90», «1ч 30м» или «45 мин».',
      ephemeral: true,
    });
  }

  const dm = await interaction.user.createDM();
  const startedAt = Date.now();
  const endsAt = startedAt + ms;
  const id = `${interaction.user.id}-${startedAt}`;

  const message = await dm.send(buildTimerPayload({ name, startedAt, endsAt }, id));

  const timer = {
    id, userId: interaction.user.id, name, startedAt, endsAt,
    channelId: message.channelId, messageId: message.id,
  };
  timers.push(timer);
  saveTimers();
  startTicking(timer);

  const reply = interaction.guildId
    ? 'Таймер запущен, смотри в личных сообщениях 👉'
    : 'Таймер запущен ⏱️';
  return interaction.reply({ content: reply, ephemeral: true });
}

async function handleCancelButton(interaction) {
  const id = interaction.customId.slice(CANCEL_PREFIX.length);
  const timer = timers.find((t) => t.id === id);
  if (!timer) {
    return interaction.update({ content: 'Этот таймер уже неактивен.', embeds: [], components: [] }).catch(() => {});
  }
  removeTimer(id);
  const embed = new EmbedBuilder()
    .setColor(0x616166)
    .setTitle(`⏱️ ${timer.name}`)
    .setDescription('Отменён.');
  const newButtonRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(NEW_TIMER_BUTTON_ID)
      .setLabel('Новый таймер')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Secondary),
  );
  await interaction.update({ embeds: [embed], components: [newButtonRow] });
}

// --------------------------------------------------------- отрисовка таймера

function progressBar(fraction, size = 14) {
  const filled = Math.max(0, Math.min(size, Math.round(fraction * size)));
  return '█'.repeat(filled) + '░'.repeat(size - filled);
}

function buildTimerPayload(timer, id) {
  const now = Date.now();
  const remainingMs = Math.max(0, timer.endsAt - now);
  const totalMs = timer.endsAt - timer.startedAt;
  const elapsedFraction = totalMs > 0 ? 1 - remainingMs / totalMs : 1;

  const embed = new EmbedBuilder()
    .setColor(remainingMs > 0 ? 0xff7a1a : 0x4ade80)
    .setTitle(`⏱️ ${timer.name}`)
    .setDescription(
      remainingMs > 0
        ? `Осталось: **${formatDuration(remainingMs)}**\n${progressBar(elapsedFraction)}`
        : 'Завершён ✅',
    );

  const buttons = [];
  if (remainingMs > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`${CANCEL_PREFIX}${id}`)
        .setLabel('Отменить')
        .setStyle(ButtonStyle.Danger),
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setCustomId(NEW_TIMER_BUTTON_ID)
      .setLabel('Новый таймер')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(...buttons)] };
}

// -------------------------------------------------------------- жизненный цикл

function startTicking(timer) {
  const interval = setInterval(async () => {
    try {
      const channel = await client.channels.fetch(timer.channelId);
      const message = await channel.messages.fetch(timer.messageId);
      await message.edit(buildTimerPayload(timer, timer.id));
    } catch (e) {
      // сообщение могли удалить — не страшно, таймер всё равно сработает
    }
  }, TICK_MS);
  ticking.set(timer.id, interval);

  const delay = timer.endsAt - Date.now();
  const timeout = setTimeout(() => fireTimer(timer), Math.max(0, delay));
  finishing.set(timer.id, timeout);
}

function resumeAll() {
  for (const timer of timers) {
    startTicking(timer);
  }
}

async function fireTimer(timer) {
  clearInterval(ticking.get(timer.id));
  ticking.delete(timer.id);
  removeTimer(timer.id);

  try {
    const channel = await client.channels.fetch(timer.channelId);
    const message = await channel.messages.fetch(timer.messageId).catch(() => null);
    if (message) await message.edit(buildTimerPayload(timer, timer.id));

    const user = await client.users.fetch(timer.userId);
    for (let i = 0; i < PING_COUNT; i++) {
      await user.send(`⏰ Таймер «${timer.name}» закончился`);
      if (i < PING_COUNT - 1) await sleep(PING_GAP_MS);
    }
  } catch (e) {
    console.error(`Не смог завершить таймер ${timer.id}:`, e.message);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

client.login(TOKEN);
