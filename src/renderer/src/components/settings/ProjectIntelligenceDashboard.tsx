import { BookOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '@renderer/stores/chat-store'
import { CodeGraphDashboard } from './CodeGraphDashboard'
import { ProjectWikiPanel } from './ProjectWikiPanel'
import { ProjectTasksAssistantsPanel } from '../project/ProjectTasksAssistantsPanel'
import {
  SETTINGS_PANEL_CLASS,
  SettingsInfoNotice,
  SettingsPageHeader,
  SettingsPanelSection
} from './settings-primitives'

export function ProjectIntelligenceDashboard(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const activeProjectId = useChatStore((state) => state.activeProjectId)
  const activeProject = useChatStore((state) =>
    state.projects.find((project) => project.id === activeProjectId)
  )
  const projectRoot = activeProject?.workingFolder

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader
        icon={BookOpen}
        title={t('projectIntelligence.title')}
        description={t('projectIntelligence.description')}
      />
      <SettingsInfoNotice>
        {projectRoot ? (
          <span className="[overflow-wrap:anywhere]">
            {t('projectIntelligence.activeProject', { path: projectRoot })}
          </span>
        ) : (
          t('projectIntelligence.noProject')
        )}
      </SettingsInfoNotice>
      <SettingsPanelSection title="任务 / 助手">
        <ProjectTasksAssistantsPanel
          workspaceId={activeProjectId ?? 'local-personal'}
          assistants={[
            {
              assistantId: 'assistant:default',
              name: activeProject?.name ? `${activeProject.name} 助手` : '默认账号助手',
              role: '主控',
              active: true
            }
          ]}
          tickets={[]}
        />
      </SettingsPanelSection>
      <SettingsPanelSection title={t('projectIntelligence.wikiTitle')}>
        <ProjectWikiPanel projectRoot={projectRoot ?? null} embedded />
      </SettingsPanelSection>
      <SettingsPanelSection title={t('projectIntelligence.codeGraphTitle')}>
        <CodeGraphDashboard />
      </SettingsPanelSection>
    </div>
  )
}
