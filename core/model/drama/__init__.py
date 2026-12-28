# core/model/drama/__init__.py
"""
作られる作品のモデル(docs/model_design.md)。クラスと属性だけを定義している(機能は合意してから加える)。
"""

from core.model.drama.act import Act
from core.model.drama.cast import Cast, CastBilling, Performance, VoiceGender
from core.model.drama.character import Biography, Character
from core.model.drama.character_group import CharacterGroup
from core.model.drama.dramaturgy import Dramaturgy, TranslationNote
from core.model.drama.feature import AdditionalFeature, Characteristic
from core.model.drama.history import History
from core.model.drama.location import Location
from core.model.drama.premise import Premise
from core.model.drama.proposal import Proposal, ProposalCharacter
from core.model.drama.relationship import Relationship
from core.model.drama.scene import Scene, SpeechShare
from core.model.drama.script import Line, Script
from core.model.drama.script_element import (
    Atmosphere,
    Dialogue,
    Direction,
    Music,
    ScriptElement,
    SoundEffect,
    Translation,
)
from core.model.drama.site_flow import SiteFlow, SiteFlowDirection
from core.model.drama.situation import Situation
from core.model.drama.speech_style import SentenceEnding, SentenceEndingKind, SpeechStyle
from core.model.drama.temporal import (
    StringDateType,
    TemporalEdge,
    TemporalNode,
    TemporalRelationKind,
)
from core.model.drama.term import ReadingScheme, Term, TermForm, TermKind, TermReading

__all__ = [
    "Act",
    "AdditionalFeature",
    "Atmosphere",
    "Biography",
    "Cast",
    "CastBilling",
    "Character",
    "CharacterGroup",
    "Characteristic",
    "Dialogue",
    "Direction",
    "Translation",
    "Dramaturgy",
    "TranslationNote",
    "History",
    "Line",
    "Location",
    "Music",
    "Performance",
    "Premise",
    "ReadingScheme",
    "Proposal",
    "ProposalCharacter",
    "Relationship",
    "Scene",
    "Script",
    "ScriptElement",
    "SentenceEnding",
    "SentenceEndingKind",
    "SiteFlow",
    "SiteFlowDirection",
    "Situation",
    "SoundEffect",
    "SpeechShare",
    "SpeechStyle",
    "StringDateType",
    "TemporalEdge",
    "TemporalNode",
    "TemporalRelationKind",
    "Term",
    "TermForm",
    "TermKind",
    "TermReading",
    "VoiceGender",
]
