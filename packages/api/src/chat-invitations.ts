import type { Database } from './store.js'

// The chat client still expects these labels on the wire. Only active invitations are visible.
const statusNames = { 1:'Sent', 2:'Opened', 3:'Joined' } as const
type Invite = {
  id:string; chatId:string; createdAt:string; updatedAt:string; status:keyof typeof statusNames
  joinedUserId?:string; added?:number
}

export async function chatInvitations(db: Database, org: string, solutionId: string, user: string, chat?: string) {
  // The caller has verified the member and, for the owner's view, ownership of the actual chat.
  const { resources } = await db.data.items.query<Invite>({
    query: `SELECT c.id,c.chatId,c.chatTitle,c.status,c.email,c.subject,c.inviterUserId,c.inviterOrganizationId,
      c.inviterName,c.inviterEmail,c.inviterHandle,c.inviterPhoto,c.sentAt,c.openedAt,c.openCount,c.joinedAt,
      c.joinedUserId,c.joinedEmail,c.joinedName,c.joinedHandle,c.joinedPhoto,c.added,c.noticedAt,c.createdAt,c.updatedAt
      FROM c WHERE c.entityName = 'MemberChatInvitation' AND c.partitionKey = @org AND c.organizationId = @org
      AND c.inviterOrganizationId = @org AND c.solutionId = @app AND NOT IS_DEFINED(c.garbageBinAt)
      AND ${chat ? 'c.chatId = @chat AND c.inviterUserId = @user AND c.status IN (1,2,3)'
        : 'c.joinedUserId = @user AND c.inviterUserId != @user AND c.status = 3'}
      ORDER BY c.createdAt DESC`,
    parameters: [{name:'@org',value:org},{name:'@app',value:solutionId},{name:'@user',value:user},
      ...(chat ? [{name:'@chat',value:chat}] : [])],
  }, { partitionKey:org }).fetchAll()
  const project = ({ status,added,...row }: Invite) => ({ ...row,status:statusNames[status],...(added === 1 ? {added:true} : {}) })
  if (!chat) {
    const latest = new Map<string,Invite>()
    for (const row of resources) if (!latest.has(row.chatId)) latest.set(row.chatId,row)
    return { invitations: [...latest.values()].map(project) }
  }
  const joined = resources.filter(row => row.status === 3).sort((a,b) => a.updatedAt.localeCompare(b.updatedAt))
  return { invitations:resources.reverse().map(project),hasInvited:resources.length > 0,
    joinedPeople:[...new Set(joined.flatMap(row => row.joinedUserId ? [row.joinedUserId] : []))] }
}
