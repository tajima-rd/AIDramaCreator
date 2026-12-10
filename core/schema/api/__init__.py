# core/schema/api/__init__.py
"""
core と api の間でやり取りされるAPIリクエスト/レスポンスの型。

1つの型は必ずcore/service/apiの1つの関数(=1つの処理)に対応させ、複数の処理の
結果を1つにまとめた型は作らない。ディスクに永続化されるYAMLファイル形式の
スキーマ(core.schema.formats)とは別物。ファイルはcore/service/api・api/routersと同じリソース単位。
"""

from .agent_default import AgentDefaultListResult
from .ai_build import (
    AiBuildClearResult,
    AiBuildMessageInfo,
    AiBuildMessageListResult,
    AiBuildProposalActionRequest,
    AiBuildSendRequest,
    AiBuildStepInfo,
    AiBuildStepListResult,
)
from .character_import import (
    CharacterConflictCheckRequest,
    CharacterConflictCheckResult,
    CharacterImportRequest,
    CharacterImportResult,
)
from .dataset import (
    DatasetContent,
    DatasetDeleteResult,
    DatasetFileLocation,
    DatasetFileUploadRequest,
    DatasetListResult,
    DatasetMetadataUpdateRequest,
    DatasetSummary,
)
from .drama_draft import (
    DramaDraftChangeResult,
    DramaDraftConfirmRequest,
    DramaDraftConfirmResult,
    DramaDraftCreateRequest,
    DramaDraftGeodataImportRequest,
    DramaDraftGeodataImportResult,
    DramaDraftImportPathRequest,
    DramaDraftInfo,
    DramaDraftListResult,
    DramaDraftMapAuxiliaryFeature,
    DramaDraftMapAuxiliaryLayer,
    DramaDraftMapLocation,
    DramaDraftMapResult,
    DramaDraftMapSaveRequest,
    DramaDraftMapSaveResult,
    DramaDraftMapSiteFlow,
    DramaDraftRevisionListResult,
    DramaDraftRevisionSummary,
)
from .drama_model import DramaModelVersionListResult, DramaModelVersionSummary
from .preference import (
    ApiKeyInfo,
    ApiKeyUpdateRequest,
    ApiUrlCandidateInfo,
    ApiUrlCandidateListResult,
    EmbeddingConnectionTestRequest,
    EmbeddingConnectionTestResult,
    GenaiClientInfo,
    GenaiSettingInfo,
    LlmConnectionTestRequest,
    LlmConnectionTestResult,
    ModelListRequest,
    ModelListResult,
    PreferenceInfo,
    PreferenceUpdateRequest,
)
from .project import (
    ProjectCreateRequest,
    ProjectImportResult,
    ProjectInfo,
    ProjectListResult,
    ProjectOpenRequest,
    ProjectPropertiesUpdateRequest,
    ProjectSaveAsRequest,
    ProjectUpdatePathRequest,
)
from .language import LanguageInfo, LanguageListResult
from .recording import (
    RecordingCreateRequest,
    RecordingLanguageInfo,
    RecordingListResult,
    RecordingSceneInfo,
)
from .scene_translation import SceneTranslationLine, SceneTranslationRequest, SceneTranslationResult
from .script_csv import ScriptCsvImportRequest, ScriptCsvImportResult
from .voice import VoiceListResult, VoiceSummary

from .workspace import (
    FolderEntryInfo,
    FolderListResult,
    FolderShortcut,
    WorkspaceInfo,
    WorkspaceUpdateRequest,
)

from .change_log import (
    ChangeLogDeleteResult,
    ChangeLogEntryInfo,
    ChangeLogEntryRequest,
    ChangeLogListResult,
)
from .reconcile import (
    ReconcileApplyRequest,
    ReconcileApplyResult,
    ReconcileFindingInfo,
    ReconcileProposalInfo,
    ReconcileProposeRequest,
)

__all__ = [
    "AgentDefaultListResult",
    "AiBuildClearResult",
    "AiBuildMessageInfo",
    "AiBuildMessageListResult",
    "AiBuildProposalActionRequest",
    "AiBuildSendRequest",
    "AiBuildStepInfo",
    "AiBuildStepListResult",
    "CharacterConflictCheckRequest",
    "CharacterConflictCheckResult",
    "CharacterImportRequest",
    "CharacterImportResult",
    "DramaDraftChangeResult",
    "DramaDraftConfirmRequest",
    "DramaDraftConfirmResult",
    "DramaDraftCreateRequest",
    "DramaDraftGeodataImportRequest",
    "DramaDraftGeodataImportResult",
    "DramaDraftImportPathRequest",
    "DramaDraftInfo",
    "DramaDraftListResult",
    "DramaDraftMapAuxiliaryFeature",
    "DramaDraftMapAuxiliaryLayer",
    "DramaDraftMapLocation",
    "DramaDraftMapResult",
    "DramaDraftMapSaveRequest",
    "DramaDraftMapSaveResult",
    "DramaDraftMapSiteFlow",
    "DramaDraftRevisionListResult",
    "DramaDraftRevisionSummary",
    "DramaModelVersionListResult",
    "DramaModelVersionSummary",
    "DatasetContent",
    "DatasetDeleteResult",
    "DatasetFileLocation",
    "DatasetFileUploadRequest",
    "DatasetListResult",
    "DatasetMetadataUpdateRequest",
    "DatasetSummary",
    "ApiKeyInfo",
    "ApiKeyUpdateRequest",
    "ApiUrlCandidateInfo",
    "ApiUrlCandidateListResult",
    "EmbeddingConnectionTestRequest",
    "EmbeddingConnectionTestResult",
    "GenaiClientInfo",
    "GenaiSettingInfo",
    "LlmConnectionTestRequest",
    "LlmConnectionTestResult",
    "ModelListRequest",
    "ModelListResult",
    "PreferenceInfo",
    "PreferenceUpdateRequest",
    "ProjectCreateRequest",
    "ProjectImportResult",
    "ProjectInfo",
    "ProjectListResult",
    "ProjectOpenRequest",
    "ProjectPropertiesUpdateRequest",
    "ProjectSaveAsRequest",
    "ProjectUpdatePathRequest",
    "LanguageInfo",
    "LanguageListResult",
    "RecordingCreateRequest",
    "RecordingLanguageInfo",
    "RecordingListResult",
    "RecordingSceneInfo",
    "SceneTranslationLine",
    "SceneTranslationRequest",
    "SceneTranslationResult",
    "ScriptCsvImportRequest",
    "ScriptCsvImportResult",
    "VoiceListResult",
    "VoiceSummary",
    "FolderEntryInfo",
    "FolderListResult",
    "FolderShortcut",
    "WorkspaceInfo",
    "WorkspaceUpdateRequest",
    "ChangeLogDeleteResult",
    "ChangeLogEntryInfo",
    "ChangeLogEntryRequest",
    "ChangeLogListResult",
    "ReconcileApplyRequest",
    "ReconcileApplyResult",
    "ReconcileFindingInfo",
    "ReconcileProposalInfo",
    "ReconcileProposeRequest",
]
