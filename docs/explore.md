# Explore on Linux

Open **Design** and choose a reference form or saved design. **Explore** opens a workspace for comparing variations. Start with a pencil cup, choose **Color only**, select four compatible owned spools, check **Base band** and generate 20 variations. If the starting cup has one band, Explore divides it at print-layer boundaries. A pinned base keeps its assigned filament. An unassigned base takes the first selected spool, and the result shows that assumption.

Each card renders a native design. Drag the model to turn it. Check **Compare** on several cards, open the **Compare** view, and select a card to inspect the changes. **Save variation** adds a new editable design and keeps you in Explore. **Save & open in editor** opens that copy for editing, slicing or 3MF export. Use **Recent sessions** to revisit the alternatives or undo an untouched saved copy. **Seed** repeats a set of proposals for the same inputs. Generating with a different seed explores more alternatives.

For a multipart figure, select **Pocket monster**. Pin the eyes under **Parts**, then use **Edit specific regions** to select the shirt. **Pattern only** applies different printable patterns. To request a dimension change, use **Describe an edit** and enter “make the cup 90 mm tall.” Choose a reference form under **Starting point** to create a design. The local interpreter handles its documented shapes, measurements, inventory colors and region treatments. Review its changes before saving.

**Choose from** can load a Studio palette or one printer's recorded slot assignments. Owned filament, recorded loads, and the slot limit are distinct inputs. If no proposal meets those constraints, the workspace explains which constraint to change. A completed preview is a design proposal. Use **Slice preview** on the accepted copy to obtain machine-specific time, material and toolpaths.

## Fused meshes

Choose **Figurines → Fused monster** or a single-solid reference/import, then **Inspector → Paint surface**. Paint and name selections directly on the original mesh, assign owned filaments and finishes, and apply them to the design. The original multipart **Pocket monster** still exposes its authored components. Local suggestions on imported meshes use geometry. Reference labels on the bundled figure come from its known source parts. Review each suggestion before accepting it.

## Sessions and integration

The Linux host serves contract version 1 at `GET /api/v1/explore/capabilities`. A session starts with `POST /api/v1/explore/sessions` and a stable `request_id`. A saved input includes its ID and reviewed revision. Watch numbered events with `GET /api/v1/explore/sessions/{id}?after=N`. UI and external MCP use the same handlers, generated recipes and validators. Local MCP exposes `get_design_capabilities`, `explore_object_design`, `get_design_exploration` and `review_design_exploration`.

Send `accept`, `discard`, `cancel` or `undo` to the session action endpoint with a request ID. Acceptance takes a candidate ID. Use the observed session revision on review decisions. Repeat an interrupted operation with the same key and arguments. Session events, proposals, receipts and accepted copies are persisted by the host. An updated source or edited copy prompts a fresh review before acceptance or undo.

This Linux preview runs the engine and simulated assistance locally. The standard path works without an account. **Test credits** exercises reservations and receipts with simulated balances. The Nearby gateway keeps the preview endpoints local during this phase. [Local simulator, evaluation suite and print reports](local-assistance.md)
