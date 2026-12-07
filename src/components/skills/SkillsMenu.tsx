import capitalize from 'lodash-es/capitalize.js'
import { tSync } from '../../i18n/index.js'
import {
  type Command,
  type CommandBase,
  type CommandResultDisplay,
  getCommandName,
  type PromptCommand,
} from '../../commands/index.js'
import { Box, Text } from '../../ink/index.js'
import { estimateSkillFrontmatterTokens, getSkillsPath } from '../../skills/loadSkillsDir.js'
import { getDisplayPath } from '../../services/infra/file.js'
import { formatTokens } from '../../utils/format.js'
import { getSettingSourceName, type SettingSource } from '../../services/settings/constants.js'
import { plural } from '../../utils/stringUtils.js'
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js'
import { Dialog } from '../design-system/Dialog.js'

// Skills are always PromptCommands with CommandBase properties
type SkillCommand = CommandBase & PromptCommand
type SkillSource = SettingSource | 'plugin' | 'mcp'
type Props = {
  onExit: (
    result?: string,
    options?: {
      display?: CommandResultDisplay
    },
  ) => void
  commands: Command[]
}
function getSourceTitle(source: SkillSource): string {
  if (source === 'plugin') {
    return tSync('skills.menu.pluginSkills')
  }
  if (source === 'mcp') {
    return tSync('skills.menu.mcpSkills')
  }
  return tSync('skills.menu.sourceSkills', { source: capitalize(getSettingSourceName(source)) })
}
function getSourceSubtitle(source: SkillSource, skills: SkillCommand[]): string | undefined {
  // MCP skills show server names; file-based skills show filesystem paths.
  // Skill names are `<server>:<skill>`, not `mcp__<server>__…`.
  if (source === 'mcp') {
    const servers = [
      ...new Set(
        skills
          .map((s) => {
            const idx = s.name.indexOf(':')
            return idx > 0 ? s.name.slice(0, idx) : null
          })
          .filter((n): n is string => n != null),
      ),
    ]
    return servers.length > 0 ? servers.join(', ') : undefined
  }
  const skillsPath = getDisplayPath(getSkillsPath(source, 'skills'))
  const hasCommandsSkills = skills.some((s) => s.loadedFrom === 'commands_DEPRECATED')
  return hasCommandsSkills
    ? `${skillsPath}, ${getDisplayPath(getSkillsPath(source, 'commands'))}`
    : skillsPath
}
export function SkillsMenu({ onExit, commands }: Props) {
  const skills = commands.filter(
    (cmd) =>
      cmd.type === 'prompt' &&
      (cmd.loadedFrom === 'skills' ||
        cmd.loadedFrom === 'commands_DEPRECATED' ||
        cmd.loadedFrom === 'plugin' ||
        cmd.loadedFrom === 'mcp'),
  )
  const groups: Record<string, Command[]> = {
    policySettings: [],
    userSettings: [],
    projectSettings: [],
    localSettings: [],
    flagSettings: [],
    plugin: [],
    mcp: [],
  }
  for (const skill of skills) {
    const source = (skill as unknown as { source: SkillSource }).source
    if (source in groups) {
      groups[source].push(skill)
    }
  }
  for (const group of Object.values(groups)) {
    group.sort((a, b) => getCommandName(a).localeCompare(getCommandName(b)))
  }
  const skillsBySource = groups
  const handleCancel = () => {
    onExit(tSync('skills.menu.dismissed'), {
      display: 'system',
    })
  }
  if (skills.length === 0) {
    return (
      <Dialog
        title={tSync('skills.menu.title')}
        subtitle={tSync('skills.menu.noSkills')}
        onCancel={handleCancel}
        hideInputGuide={true}
      >
        {<Text dimColor={true}>{tSync('skills.menu.createHint')}</Text>}
        {
          <Text dimColor={true} italic={true}>
            <ConfigurableShortcutHint
              action="confirm:no"
              context="Confirmation"
              fallback="Esc"
              description="close"
            />
          </Text>
        }
      </Dialog>
    )
  }
  const renderSkill = (skill_0: Command) => {
    const estimatedTokens = estimateSkillFrontmatterTokens(skill_0)
    const _tokenDisplay = `~${formatTokens(estimatedTokens)}`
    const skillCasted = skill_0 as unknown as {
      source: SkillSource
      pluginInfo?: { pluginManifest: { name: string } }
    }
    const pluginName =
      skillCasted.source === 'plugin' ? skillCasted.pluginInfo?.pluginManifest.name : undefined
    return (
      <Box key={`${getCommandName(skill_0)}-${skillCasted.source}`}>
        <Text>{getCommandName(skill_0)}</Text>
        <Text dimColor={true}>
          {pluginName ? ` · ${pluginName}` : ''} ·{' '}
          {tSync('skills.menu.descriptionTokens', { count: estimatedTokens })}
        </Text>
      </Box>
    )
  }
  const renderSkillGroup = (source_0: SkillSource) => {
    const groupSkills = skillsBySource[source_0]
    if (groupSkills.length === 0) {
      return null
    }
    const title = getSourceTitle(source_0)
    const subtitle = getSourceSubtitle(source_0, groupSkills as unknown as SkillCommand[])
    return (
      <Box flexDirection="column" key={source_0}>
        <Box>
          <Text bold={true} dimColor={true}>
            {title}
          </Text>
          {subtitle && <Text dimColor={true}> ({subtitle})</Text>}
        </Box>
        {groupSkills.map((skill_1: Command) => renderSkill(skill_1))}
      </Box>
    )
  }
  const skillPlural = plural(skills.length, 'skill')
  const projectSkillsSection = renderSkillGroup('projectSettings')
  const userSkillsSection = renderSkillGroup('userSettings')
  const policySkillsSection = renderSkillGroup('policySettings')
  const pluginSkillsSection = renderSkillGroup('plugin')
  const mcpSkillsSection = renderSkillGroup('mcp')
  return (
    <Dialog
      title={tSync('skills.menu.title')}
      subtitle={tSync('skills.menu.subtitle', { count: skills.length, skill: skillPlural })}
      onCancel={handleCancel}
      hideInputGuide={true}
    >
      {
        <Box flexDirection="column" gap={1}>
          {projectSkillsSection}
          {userSkillsSection}
          {policySkillsSection}
          {pluginSkillsSection}
          {mcpSkillsSection}
        </Box>
      }
      {
        <Text dimColor={true} italic={true}>
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="close"
          />
        </Text>
      }
    </Dialog>
  )
}
