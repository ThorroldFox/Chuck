import { useEffect, useState } from "react";
import {
	Alert,
	Box,
	Button,
	CircularProgress,
	Dialog,
	DialogActions,
	DialogContent,
	DialogTitle,
	IconButton,
	Tooltip,
	Typography,
} from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import WrapTextIcon from "@mui/icons-material/WrapText";

export interface TextPreviewDialogProps {
	open: boolean;
	fileName: string;
	loadText?: () => Promise<string>;
	text?: string;
	onClose: () => void;
}

/**
 * Modal dialogue that previews a retrieved plain text, code, or configuration payload inline
 * and offers a one-click "Copy Text" action and word-wrap toggle. The text content can either
 * be supplied directly via `text` or fetched lazily via `loadText` without writing to the user's Downloads folder.
 */
export function TextPreviewDialog({
	open,
	fileName,
	loadText,
	text,
	onClose,
}: TextPreviewDialogProps) {
	const [textContent, setTextContent] = useState<string | null>(text ?? null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [copied, setCopied] = useState(false);
	const [wrapLines, setWrapLines] = useState(true);

	useEffect(() => {
		if (!open) return;

		setCopied(false);

		if (typeof text === "string") {
			setTextContent(text);
			setLoadFailed(false);
			return;
		}

		if (!loadText) {
			setTextContent("");
			setLoadFailed(false);
			return;
		}

		let cancelled = false;
		setTextContent(null);
		setLoadFailed(false);

		loadText()
			.then((loaded) => {
				if (!cancelled) {
					setTextContent(loaded);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setLoadFailed(true);
				}
			});

		return () => {
			cancelled = true;
		};
	}, [open, loadText, text]);

	const handleCopy = async () => {
		if (!textContent) return;
		try {
			await navigator.clipboard.writeText(textContent);
			setCopied(true);
			setTimeout(() => setCopied(false), 2000);
		} catch {
			// Clipboard write fallback or error
		}
	};

	const lineCount = textContent ? textContent.split(/\r\n|\r|\n/).length : 0;
	const charCount = textContent ? textContent.length : 0;

	return (
		<Dialog
			open={open}
			onClose={onClose}
			maxWidth="md"
			fullWidth
			aria-labelledby="text-preview-title"
		>
			<DialogTitle
				id="text-preview-title"
				sx={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 1.5,
					flexWrap: "wrap",
					pb: 1,
				}}
			>
				<Box sx={{ minWidth: 0, flex: "1 1 auto" }}>
					<Typography
						variant="h6"
						component="div"
						sx={{
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
							fontWeight: 600,
						}}
					>
						{fileName}
					</Typography>
					{textContent !== null && !loadFailed && (
						<Typography variant="caption" color="text.secondary">
							{lineCount} {lineCount === 1 ? "line" : "lines"} • {charCount} {charCount === 1 ? "character" : "characters"}
						</Typography>
					)}
				</Box>
				{textContent !== null && !loadFailed && (
					<Tooltip
						title={wrapLines ? "Disable word wrap" : "Enable word wrap"}
						placement="top"
					>
						<IconButton
							size="small"
							onClick={() => setWrapLines((prev) => !prev)}
							color={wrapLines ? "primary" : "default"}
							aria-label={wrapLines ? "Disable word wrap" : "Enable word wrap"}
						>
							<WrapTextIcon fontSize="small" />
						</IconButton>
					</Tooltip>
				)}
			</DialogTitle>
			<DialogContent
				sx={{
					display: "flex",
					flexDirection: "column",
					minHeight: 160,
					pt: 1,
				}}
			>
				{loadFailed ? (
					<Alert severity="error" sx={{ width: "100%" }}>
						This file could not be loaded. It may have been burnt or expired.
					</Alert>
				) : textContent !== null ? (
					<Box
						component="pre"
						sx={{
							m: 0,
							p: 2,
							fontFamily:
								'Consolas, "Roboto Mono", "Courier New", monospace',
							fontSize: "0.85rem",
							lineHeight: 1.5,
							whiteSpace: wrapLines ? "pre-wrap" : "pre",
							wordBreak: wrapLines ? "break-word" : "normal",
							overflowX: wrapLines ? "hidden" : "auto",
							maxHeight: "65vh",
							overflowY: "auto",
							bgcolor: "background.default",
							color: "text.primary",
							borderRadius: 1,
							border: "1px solid",
							borderColor: "divider",
							tabSize: 4,
						}}
					>
						{textContent.replace(/\r(?!\n)/g, "\n")}
					</Box>
				) : (
					<Box
						sx={{
							display: "flex",
							justifyContent: "center",
							alignItems: "center",
							minHeight: 160,
						}}
					>
						<CircularProgress aria-label="Loading preview" />
					</Box>
				)}
			</DialogContent>
			<DialogActions sx={{ px: 3, pb: 2 }}>
				{textContent !== null && (
					<Button
						variant="outlined"
						size="small"
						startIcon={
							copied ? (
								<CheckIcon fontSize="small" color="success" />
							) : (
								<ContentCopyIcon fontSize="small" />
							)
						}
						onClick={handleCopy}
					>
						{copied ? "Copied!" : "Copy Text"}
					</Button>
				)}
				<Button onClick={onClose}>Close</Button>
			</DialogActions>
		</Dialog>
	);
}
