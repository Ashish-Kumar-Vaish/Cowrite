-- DropForeignKey
ALTER TABLE "DocumentVersion" DROP CONSTRAINT "DocumentVersion_authorId_fkey";

-- AlterTable
ALTER TABLE "DocumentVersion" ALTER COLUMN "authorId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "RevokedCollaborator" (
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevokedCollaborator_pkey" PRIMARY KEY ("documentId","userId")
);

-- AddForeignKey
ALTER TABLE "RevokedCollaborator" ADD CONSTRAINT "RevokedCollaborator_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RevokedCollaborator" ADD CONSTRAINT "RevokedCollaborator_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVersion" ADD CONSTRAINT "DocumentVersion_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
