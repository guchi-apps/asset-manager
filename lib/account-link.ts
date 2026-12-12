// Supabaseのユーザーとアプリ内のUserを対応付ける（Issue #641）。
//
// Supabaseは他のアプリと共有しており、どこかでSupabaseのユーザーが削除・再作成されると、
// 同じGoogleアカウントでも新しいSupabaseユーザーID（user.id）でログインしてくる。
// 以前のコールバックは「メールでUserを探し、supabaseUserIdが空のときだけ書き込む」実装で、
// 旧IDが残っていると新IDへ紐付かず、ログイン後に資産・取引が1件も見えない状態になっていた。
//
// 再紐付けはUser.idを保ったままsupabaseUserIdだけを付け替え、関連データには触らない。
// 根拠にするのは、Supabaseがプロバイダ（Google）から受け取った本人情報（identities）のうち
// 確認済みのメールだけ。user_metadataは本人がupdateUser()で書き換えられるため使わない。
//
// Userはここでは作らない（Issue #1890）。Supabaseは共有のため、作成を認めるとGoogleアカウントを
// 持つ誰でもAIを使う機能を呼べて、API料金を発生させられる。利用者を増やすときはUserの行を手で足す
// （docs/auth-account-link.md）。
// Issue #1937 以降は、StatusHubの共通アクセス設定で許可された利用者に限り、初回ログインで作る
// （許可の判定は lib/account-link-session.ts。ここでは許可済みの呼び出しだけが allowCreate を渡す）。

export const ACCOUNT_LINK_PROVIDER = "google"

/** Supabaseの`User`のうち、判定に使う部分だけ */
export interface AccountLinkAuthUser {
    id: string
    email?: string | null
    email_confirmed_at?: string | null
    identities?: Array<{
        provider: string
        identity_data?: Record<string, unknown> | null
    }> | null
}

export interface AccountLinkUserRow {
    id: string
    email: string | null
    supabaseUserId: string | null
}

export interface AccountLinkStore {
    findBySupabaseUserId(supabaseUserId: string): Promise<AccountLinkUserRow | null>
    findByEmail(email: string): Promise<AccountLinkUserRow | null>
    /**
     * `supabaseUserId`が`expected`のままのときだけ`next`へ付け替え、付け替えたかを返す。
     * 判定と更新のあいだに別のリクエストが書き換えた場合はfalse（上書きしない）。
     */
    relink(userId: string, expected: string | null, next: string): Promise<boolean>
    /** 新しいUserを作る。メールまたはsupabaseUserIdが既にあれば一意制約違反（P2002）で投げる */
    create(email: string, supabaseUserId: string): Promise<AccountLinkUserRow>
}

export type AccountLinkResult =
    | { kind: "linked"; userId: string }
    | { kind: "created"; userId: string }
    | { kind: "relinked"; userId: string; replacedPreviousId: boolean }
    | { kind: "rejected"; reason: AccountLinkRejectReason }

export type AccountLinkRejectReason =
    /** Supabaseのユーザーにメールが無い */
    | "missing_email"
    /** 同じメールのUserが無い（新規登録は受け付けない） */
    | "not_registered"
    /** 既存Userのメールと一致するが、プロバイダが確認したメールではない */
    | "unverified"
    /** StatusHubの共通アクセス設定で許可されていない（取り消し・許可なしの明示的な拒否） */
    | "access_denied"
    /** StatusHubの判定を取得できなかった（一時障害）。拒否ではないので、呼び出し側はセッションを破棄しない */
    | "unavailable"
    /** 同時に別の紐付けが進んでいて、何度読み直しても確定できない */
    | "conflict"

const MAX_ATTEMPTS = 3

function normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
}

/**
 * プロバイダ（Google）が確認済みとして返したメール。確認できなければnull。
 *
 * `identities[].identity_data`はSupabaseがOAuthの応答から保存する値で、
 * クライアントから書き換えられない（書き換えられる`user_metadata`とは別物）。
 * Supabase側のメール確認（`email_confirmed_at`）と、プロバイダ側の`email_verified`の両方を要求する。
 */
export function verifiedProviderEmail(user: AccountLinkAuthUser): string | null {
    if (!user.email || !user.email_confirmed_at) return null
    const email = normalizeEmail(user.email)
    const identity = (user.identities ?? []).find((candidate) => {
        if (candidate.provider !== ACCOUNT_LINK_PROVIDER) return false
        const data = candidate.identity_data ?? {}
        return (
            data.email_verified === true &&
            typeof data.email === "string" &&
            normalizeEmail(data.email) === email
        )
    })
    return identity ? email : null
}

/** Prismaの一意制約違反（P2002）。同時に付け替えが走ったときに起きる */
export function isUniqueConstraintError(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "P2002"
    )
}

/**
 * ログインしたSupabaseユーザーに対応するUserを決める。必要なら再紐付けする。
 *
 * - supabaseUserIdで見つかれば、そのUser（通常のログイン）
 * - 見つからず、同じメールのUserがあれば、確認済みメールのときだけ付け替える（User.idは保持）
 * - どちらも無ければ拒否（Userは作らない）
 *
 * DBへの書き込みに失敗した場合（一意制約違反以外）は例外をそのまま投げる。
 */
export async function resolveAccountLink(
    store: AccountLinkStore,
    authUser: AccountLinkAuthUser,
    options: { allowCreate?: boolean } = {}
): Promise<AccountLinkResult> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const linked = await store.findBySupabaseUserId(authUser.id)
        if (linked) return { kind: "linked", userId: linked.id }

        if (!authUser.email) return { kind: "rejected", reason: "missing_email" }

        const byEmail = await store.findByEmail(authUser.email)
        if (!byEmail) {
            // 作ってよいのは、呼び出し側がStatusHubの許可を確かめたとき（allowCreate）だけ（Issue #1937）
            if (!options.allowCreate) return { kind: "rejected", reason: "not_registered" }
            const verifiedNew = verifiedProviderEmail(authUser)
            if (!verifiedNew) return { kind: "rejected", reason: "unverified" }
            try {
                const created = await store.create(verifiedNew, authUser.id)
                return { kind: "created", userId: created.id }
            } catch (error) {
                if (!isUniqueConstraintError(error)) throw error
                continue // 同時に別のリクエストが作った。読み直して判定し直す
            }
        }

        const verified = verifiedProviderEmail(authUser)
        if (!verified || !byEmail.email || normalizeEmail(byEmail.email) !== verified) {
            return { kind: "rejected", reason: "unverified" }
        }

        const previous = byEmail.supabaseUserId
        try {
            const updated = await store.relink(byEmail.id, previous, authUser.id)
            if (updated) {
                return { kind: "relinked", userId: byEmail.id, replacedPreviousId: previous !== null }
            }
        } catch (error) {
            if (!isUniqueConstraintError(error)) throw error
        }
        // 付け替えのあいだに別のリクエストが書き換えた。読み直して判定し直す
    }
    return { kind: "rejected", reason: "conflict" }
}
