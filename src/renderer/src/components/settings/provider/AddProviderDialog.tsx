import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { useProviderStore } from '@renderer/stores/provider-store'
import type { ProviderType } from '@renderer/lib/api/types'

export function AddProviderDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const addProvider = useProviderStore((s) => s.addProvider)
  const [name, setName] = useState('')
  const [type, setType] = useState<ProviderType>('openai-chat')
  const [baseUrl, setBaseUrl] = useState('')

  const handleAdd = (): void => {
    if (!name.trim()) return
    addProvider({
      id: nanoid(),
      name: name.trim(),
      type,
      apiKey: '',
      baseUrl: baseUrl.trim(),
      enabled: false,
      models: [],
      createdAt: Date.now()
    })
    toast.success(t('provider.addedProvider', { name: name.trim() }))
    setName('')
    setBaseUrl('')
    setType('openai-chat')
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="settings-dialog max-w-md">
        <DialogHeader>
          <DialogTitle>{t('provider.addCustomProvider')}</DialogTitle>
          <DialogDescription>{t('provider.addCustomProviderDesc')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="space-y-2">
            <label className="text-sm font-medium">{t('provider.providerName')}</label>
            <Input
              placeholder={t('provider.providerNamePlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">{t('provider.protocolType')}</label>
            <Select value={type} onValueChange={(v) => setType(v as ProviderType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai-chat">{t('provider.openaiChatCompat')}</SelectItem>
                <SelectItem value="openai-responses">{t('provider.openaiResponses')}</SelectItem>
                <SelectItem value="anthropic">{t('provider.anthropicMessages')}</SelectItem>
                <SelectItem value="gemini">Gemini</SelectItem>
                <SelectItem value="seedance-video">{t('provider.seedanceVideo')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">{t('provider.baseUrl')}</label>
            <Input
              placeholder="https://api.example.com"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t('provider.baseUrlHint')}</p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {t('action.cancel', { ns: 'common' })}
            </Button>
            <Button disabled={!name.trim()} onClick={handleAdd}>
              {t('provider.add')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

