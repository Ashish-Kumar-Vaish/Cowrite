interface AccessDoc {
  ownerId: string;
  isPublic: boolean;
  collaborators: { userId: string; role: string }[];
}

export function resolveAccess(doc: AccessDoc, userId?: string) {
  const id = userId === "anonymous" ? undefined : userId;
  const isOwner = !!id && doc.ownerId === id;
  const collaborator = id
    ? doc.collaborators.find((c) => c.userId === id)
    : undefined;

  return {
    canRead: doc.isPublic || isOwner || !!collaborator,
    canWrite: isOwner || collaborator?.role === "EDITOR",
  };
}
