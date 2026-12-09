/**
 * 人员归属匹配。
 *
 * 历史实现使用 `负责人.includes(人名)` 做子串匹配，导致「林静」会命中
 * 「林静茹」——交班汇总把同名近似人员名下的设备也算进本次待巡检，
 * 提醒从 1 台错成 2 台。这里改为「按分隔符切分后的姓名令牌精确匹配」，
 * 同时兼容一个负责人字段里登记多人（顿号/逗号/斜杠分隔）与括号备注。
 */

const NAME_SEPARATORS = /[、,，;；/|／\s]+/

/** 去掉姓名两端空白与括号备注，例如「林静（设备组）」→「林静」。 */
export function normalizePersonName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/[（(【\[].*?[）)】\]]/g, '')
    .trim()
}

/** 把一个归属字段拆成姓名令牌列表。 */
export function ownerNameTokens(ownerField: unknown): string[] {
  return String(ownerField ?? '')
    .split(NAME_SEPARATORS)
    .map((token) => normalizePersonName(token))
    .filter((token) => token.length > 0)
}

/**
 * 判断归属字段是否属于指定人员。
 *
 * 精确规则：人员姓名与某个归属令牌完全相等才算命中；
 * 因此 `ownerMatches('林静茹', '林静')` 为 false，
 * 而 `ownerMatches('林静、周仪', '周仪')` 为 true。
 */
export function ownerMatches(ownerField: unknown, personName: unknown): boolean {
  const person = normalizePersonName(personName)
  if (!person) return false
  return ownerNameTokens(ownerField).some((token) => token === person)
}

/**
 * 宽松但安全的归属匹配：在精确令牌匹配之外，允许「人员姓名是归属令牌的
 * 完整前缀且令牌在人员名之后只跟职务/编号」的场景（如种子数据里的
 * 「林静-设备管理员」）。注意「林静茹」不会被当作「林静」的合法扩展，
 * 因为它是另一个真实姓名（后续字符是名字而不是职务分隔符）。
 */
export function ownerMatchesLoose(ownerField: unknown, personName: unknown): boolean {
  if (ownerMatches(ownerField, personName)) return true
  const person = normalizePersonName(personName)
  if (!person) return false
  return ownerNameTokens(ownerField).some((token) => {
    if (!token.startsWith(person) || token.length === person.length) return false
    const tail = token.slice(person.length)
    // 允许尾部是职务/角色/编号类后缀（以分隔符或常见职务字开头）
    return /^[-—·:：\s]*(设备|维护|巡检|值班|管理员|工程师|组长|班组|员|工|#|[A-Za-z0-9])/.test(tail)
  })
}
