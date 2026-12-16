import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Eye, EyeOff, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { useProviderStore } from '@renderer/stores/provider-store'
import {
  clearProviderChannelAuth,
  refreshProviderChannelUserInfo,
  sendProviderChannelCode,
  verifyProviderChannelCode
} from '@renderer/lib/auth/provider-auth'
import type { AIProvider } from '@renderer/lib/api/types'

export function ProviderChannelAuthSection({
  provider,
  onCopyAccountJson
}: {
  provider: AIProvider
  onCopyAccountJson: () => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const updateProvider = useProviderStore((s) => s.updateProvider)

  const [showChannelToken, setShowChannelToken] = useState(false)
  const [channelSending, setChannelSending] = useState(false)
  const [channelVerifying, setChannelVerifying] = useState(false)
  const [channelRefreshing, setChannelRefreshing] = useState(false)
  const [channelType, setChannelType] = useState<'sms' | 'email'>(
    provider.channel?.channelType ?? provider.channelConfig?.defaultChannelType ?? 'sms'
  )
  const [channelMobile, setChannelMobile] = useState('')
  const [channelEmail, setChannelEmail] = useState('')
  const [channelCode, setChannelCode] = useState('')

  useEffect(() => {
    const nextType =
      provider.channel?.channelType ?? provider.channelConfig?.defaultChannelType ?? 'sms'
    setChannelType(nextType)
    setChannelMobile('')
    setChannelEmail('')
    setChannelCode('')
  }, [provider.channel?.channelType, provider.channelConfig?.defaultChannelType])

  const channelRequiresAppToken = provider.channelConfig?.requiresAppToken !== false
  const channelAppIdLocked = provider.channelConfig?.appIdLocked === true
  const channelAppIdValue = channelAppIdLocked
    ? provider.channelConfig?.defaultAppId || provider.channel?.appId || ''
    : (provider.channel?.appId ?? '')

  const handleChannelCredentialChange = (field: 'appId' | 'appToken', value: string): void => {
    if (field === 'appId' && channelAppIdLocked) return
    const current = provider.channel ?? { appId: '', appToken: '' }
    const next = { ...current, [field]: value }
    if (current[field] !== value) {
      next.accessToken = undefined
      next.userInfo = undefined
    }
    updateProvider(provider.id, { channel: next })
  }

  const handleChannelTypeChange = (value: 'sms' | 'email'): void => {
    setChannelType(value)
    const current = provider.channel ?? { appId: '', appToken: '' }
    updateProvider(provider.id, { channel: { ...current, channelType: value } })
  }

  const handleChannelSendCode = async (): Promise<void> => {
    setChannelSending(true)
    try {
      await sendProviderChannelCode({
        providerId: provider.id,
        channelType,
        mobile: channelMobile.trim() || undefined,
        email: channelEmail.trim() || undefined
      })
      toast.success(t('provider.channelCodeSent'))
    } catch (err) {
      toast.error(t('provider.channelSendFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelSending(false)
    }
  }

  const handleChannelVerify = async (): Promise<void> => {
    setChannelVerifying(true)
    try {
      await verifyProviderChannelCode({
        providerId: provider.id,
        channelType,
        code: channelCode.trim(),
        mobile: channelMobile.trim() || undefined,
        email: channelEmail.trim() || undefined
      })
      setChannelCode('')
      toast.success(t('provider.channelVerified'))
    } catch (err) {
      toast.error(t('provider.channelVerifyFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelVerifying(false)
    }
  }

  const handleChannelRefreshUser = async (): Promise<void> => {
    setChannelRefreshing(true)
    try {
      await refreshProviderChannelUserInfo(provider.id)
      toast.success(t('provider.channelUserRefreshed'))
    } catch (err) {
      toast.error(t('provider.channelUserRefreshFailed'), {
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setChannelRefreshing(false)
    }
  }

  const handleChannelDisconnect = (): void => {
    clearProviderChannelAuth(provider.id)
    toast.success(t('provider.channelDisconnected'))
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium">{t('provider.channelLogin')}</label>
        <div className="flex items-center gap-2">
          <span
            className={`text-xs ${provider.channel?.accessToken ? 'text-emerald-600' : 'text-muted-foreground'}`}
          >
            {provider.channel?.accessToken
              ? t('provider.channelConnected')
              : t('provider.channelNotConnected')}
          </span>
          {provider.channel?.accessToken && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-1.5 text-xs"
              onClick={onCopyAccountJson}
            >
              <Copy className="size-3" />
              {t('provider.copyAccountJson')}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium">{t('provider.channelAppId')}</label>
          <Input
            placeholder={t('provider.channelAppIdPlaceholder')}
            value={channelAppIdValue}
            onChange={(e) => handleChannelCredentialChange('appId', e.target.value)}
            className="text-xs"
            disabled={channelAppIdLocked}
          />
          {channelAppIdLocked && (
            <p className="text-xs text-muted-foreground">{t('provider.channelAppIdLocked')}</p>
          )}
        </div>
        {channelRequiresAppToken ? (
          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t('provider.channelAppToken')}</label>
            <div className="relative w-full sm:w-auto">
              <Input
                type={showChannelToken ? 'text' : 'password'}
                placeholder={t('provider.channelAppTokenPlaceholder')}
                value={provider.channel?.appToken ?? ''}
                onChange={(e) => handleChannelCredentialChange('appToken', e.target.value)}
                className="pr-9 text-xs"
              />
              <button
                type="button"
                onClick={() => setShowChannelToken((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                tabIndex={-1}
              >
                {showChannelToken ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-end text-xs text-muted-foreground">
            {t('provider.channelAppTokenOptional')}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium">{t('provider.channelType')}</label>
          <Select
            value={channelType}
            onValueChange={(v) => handleChannelTypeChange(v as 'sms' | 'email')}
          >
            <SelectTrigger className="text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sms" className="text-xs">
                {t('provider.channelSms')}
              </SelectItem>
              <SelectItem value="email" className="text-xs">
                {t('provider.channelEmail')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium">
            {channelType === 'sms'
              ? t('provider.channelMobile')
              : t('provider.channelEmailAddress')}
          </label>
          <Input
            placeholder={
              channelType === 'sms'
                ? t('provider.channelMobilePlaceholder')
                : t('provider.channelEmailPlaceholder')
            }
            value={channelType === 'sms' ? channelMobile : channelEmail}
            onChange={(e) => {
              if (channelType === 'sms') setChannelMobile(e.target.value)
              else setChannelEmail(e.target.value)
            }}
            className="text-xs"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="text-xs font-medium">{t('provider.channelCode')}</label>
          <Input
            placeholder={t('provider.channelCodePlaceholder')}
            value={channelCode}
            onChange={(e) => setChannelCode(e.target.value)}
            className="text-xs"
          />
        </div>
        <div className="flex items-end">
          <Button
            variant="outline"
            size="sm"
            className="h-8 w-full gap-1 text-xs"
            disabled={channelSending}
            onClick={handleChannelSendCode}
          >
            {channelSending && <Loader2 className="size-3 animate-spin" />}
            {channelSending ? t('provider.channelSending') : t('provider.channelSendCode')}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="h-8 gap-1 text-xs"
          disabled={channelVerifying}
          onClick={handleChannelVerify}
        >
          {channelVerifying && <Loader2 className="size-3 animate-spin" />}
          {channelVerifying ? t('provider.channelVerifying') : t('provider.channelVerify')}
        </Button>
        {provider.channel?.accessToken && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={channelRefreshing}
              onClick={handleChannelRefreshUser}
            >
              {channelRefreshing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {channelRefreshing
                ? t('provider.channelRefreshing')
                : t('provider.channelRefreshUser')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={handleChannelDisconnect}
            >
              {t('provider.channelDisconnect')}
            </Button>
          </>
        )}
      </div>

      {provider.channel?.accessToken && provider.channel?.userInfo && (
        <div className="rounded-md border bg-muted/30 p-2 text-xs font-mono whitespace-pre-wrap">
          {JSON.stringify(provider.channel.userInfo, null, 2)}
        </div>
      )}
    </section>
  )
}
