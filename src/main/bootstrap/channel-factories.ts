import type { ChannelManager } from '../channels/channel-manager'

export function registerBuiltinChannelFactories(channelManager: ChannelManager): void {
  channelManager.registerFactory('feishu-bot', async (instance, notify) =>
    (await import('../channels/providers/feishu/feishu-service')).createFeishuService(
      instance,
      notify
    )
  )
  channelManager.registerFactory('dingtalk-bot', async (instance, notify) =>
    (await import('../channels/providers/dingtalk/dingtalk-service')).createDingTalkService(
      instance,
      notify
    )
  )
  channelManager.registerFactory('telegram-bot', async (instance, notify) =>
    (await import('../channels/providers/telegram/telegram-service')).createTelegramService(
      instance,
      notify
    )
  )
  channelManager.registerParserLoader(
    'telegram-bot',
    async () =>
      (await import('../channels/providers/telegram/parse-ws-message')).parseTelegramWsMessage
  )
  channelManager.registerFactory('discord-bot', async (instance, notify) =>
    (await import('../channels/providers/discord/discord-service')).createDiscordService(
      instance,
      notify
    )
  )
  channelManager.registerParserLoader(
    'discord-bot',
    async () =>
      (await import('../channels/providers/discord/parse-ws-message')).parseDiscordWsMessage
  )
  channelManager.registerFactory('whatsapp-bot', async (instance, notify) =>
    (await import('../channels/providers/whatsapp/whatsapp-service')).createWhatsAppService(
      instance,
      notify
    )
  )
  channelManager.registerParserLoader(
    'whatsapp-bot',
    async () =>
      (await import('../channels/providers/whatsapp/parse-ws-message')).parseWhatsAppWsMessage
  )
  channelManager.registerFactory('wecom-bot', async (instance, notify) =>
    (await import('../channels/providers/wecom/wecom-service')).createWeComService(instance, notify)
  )
  channelManager.registerParserLoader(
    'wecom-bot',
    async () => (await import('../channels/providers/wecom/parse-ws-message')).parseWeComWsMessage
  )
  channelManager.registerFactory('qq-bot', async (instance, notify) =>
    (await import('../channels/providers/qq/qq-service')).createQQService(instance, notify)
  )
  channelManager.registerParserLoader(
    'qq-bot',
    async () => (await import('../channels/providers/qq/parse-ws-message')).parseQQWsMessage
  )
  channelManager.registerFactory('weixin-official', async (instance, notify) =>
    (await import('../channels/providers/weixin/weixin-service')).createWeixinService(
      instance,
      notify
    )
  )
}
