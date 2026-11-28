import { useTranslate } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { setSettingsSection } from './settingsDialogState.js'
import { useDailyUsage } from '../../services/chat/dailyUsage.js'
import { totalVoiceUsage } from '../../services/chat/sessionStats.js'
import { formatTokens } from '../../services/chat/sessionStats.js'
import { ledgerSeries, ledgerTotals, useLedger } from '../../services/chat/usageLedger.js'
import styles from './AccountSettings.module.css'

/**
 * 设置 → 账户与用量：今日用量与近 30 天汇总。
 * 数字全部来自每日用量与用量账本，和「统计」页保持一致。
 */
export const AccountSettings = () => {
  const t = useTranslate()
  const daily = useDailyUsage()
  const days = useLedger((state) => state.days)

  const series = ledgerSeries(days, 30)
  const totals = ledgerTotals(series)
  const voice = totalVoiceUsage()
  const tokens = totals.input + totals.cacheRead + totals.cacheWrite + totals.output

  return (
    <div className={styles.wrap}>
      <section className={styles.card}>
        <div className={styles.head}>
          <div>
            <div className={styles.title}>{t('accountUsageTitle')}</div>
            <div className={styles.hint}>{t('accountUsageHint')}</div>
          </div>
          <Button size="s" variant="outlined" onClick={() => setSettingsSection('stats')}>
            {t('accountOpenStats')}
          </Button>
        </div>
        <div className={styles.grid}>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('accountTodayTokens')}</span>
            <span className={styles.kpiValue}>{formatTokens(daily.totalTokens)}</span>
            <span className={styles.kpiHint}>
              {t('accountBilledTokens', { tokens: formatTokens(daily.billedTokens) })}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('accountMonthTokens')}</span>
            <span className={styles.kpiValue}>{formatTokens(tokens)}</span>
            <span className={styles.kpiHint}>
              {t('accountMonthRequests', { count: totals.requests })}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('statsKpiSearches')}</span>
            <span className={styles.kpiValue}>{totals.searches}</span>
            <span className={styles.kpiHint}>{t('accountSearchesHint')}</span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('statsExtrasPages')}</span>
            <span className={styles.kpiValue}>{totals.pages}</span>
            <span className={styles.kpiHint}>{t('accountPagesHint')}</span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('statsExtrasTtsChars')}</span>
            <span className={styles.kpiValue}>{formatTokens(voice.chars)}</span>
            <span className={styles.kpiHint}>{t('accountVoiceHint')}</span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>{t('statsExtrasAsrSeconds')}</span>
            <span className={styles.kpiValue}>{formatTokens(voice.seconds)}</span>
            <span className={styles.kpiHint}>{t('accountVoiceHint')}</span>
          </div>
        </div>
        <div className={styles.note}>{t('accountExtraApiNote')}</div>
      </section>
    </div>
  )
}
