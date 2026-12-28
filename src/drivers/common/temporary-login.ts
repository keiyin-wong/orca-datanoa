export interface DatabaseLogin {
  user: string
  password: string
}

/** Returns a login other than `refused`, which the database just turned down. */
export type RefreshDatabaseLogin = (refused: DatabaseLogin) => Promise<DatabaseLogin>

/** Connection options a driver reads again for every new connection. */
export interface LoginHolder {
  user?: string
  password?: string
}

const MYSQL_LOGIN_REFUSED: ReadonlySet<string> = new Set([
  'ER_ACCESS_DENIED_ERROR',
  'ER_ACCESS_DENIED_NO_PASSWORD_ERROR',
  'ER_ACCOUNT_HAS_BEEN_LOCKED',
  'ER_MUST_CHANGE_PASSWORD_LOGIN',
])
const ORACLE_LOGIN_REFUSED = /\bORA-(?:01017|01005|28000|28001)\b/

/** Only meaningful for errors of connecting: a statement can fail with the same codes. */
export function isLoginRefused(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code: unknown = Reflect.get(error, 'code')
  const message: unknown = Reflect.get(error, 'message')
  return (
    (typeof code === 'string' && (MYSQL_LOGIN_REFUSED.has(code) || ORACLE_LOGIN_REFUSED.test(code))) ||
    (typeof message === 'string' && ORACLE_LOGIN_REFUSED.test(message))
  )
}

/**
 * Connects with the login in `holders`. When the database refuses it and it is a temporary one,
 * fetches another, stores it in every holder and connects once more.
 */
export async function connectWithFreshLogin<T>(
  connect: () => Promise<T>,
  refresh: RefreshDatabaseLogin | undefined,
  holders: readonly LoginHolder[]
): Promise<T> {
  const used: DatabaseLogin = {
    user: holders[0]?.user ?? '',
    password: holders[0]?.password ?? '',
  }
  try {
    return await connect()
  } catch (error) {
    if (!refresh || !isLoginRefused(error)) throw error
    const { user, password } = await refresh(used)
    for (const holder of holders) {
      holder.user = user
      holder.password = password
    }
    return await connect()
  }
}
