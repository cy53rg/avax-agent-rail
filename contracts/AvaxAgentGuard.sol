// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title AvaxAgentGuard
 * @notice Non-custodial spend policy and Avalanche Interchain Messaging (ICM)
 *         destination BlockchainID allowlist registry for autonomous AI agents.
 * @dev Holds zero funds. Direct native AVAX transfers revert via receive/fallback.
 */
contract AvaxAgentGuard {
    uint256 public constant WINDOW_DURATION = 1 days;

    struct AgentPolicy {
        address owner;
        uint128 perTxCap;
        uint128 dailyCap;
        uint64 windowStart;
        uint128 windowSpent;
        bool active;
        bool enforceRecipientAllowlist;
        bool enforceIcmAllowlist;
    }

    mapping(address => AgentPolicy) private _policies;
    mapping(address => mapping(address => bool)) private _allowedRecipients;
    mapping(address => mapping(bytes32 => bool)) private _allowedDestinationChains;
    mapping(address => mapping(bytes32 => bool)) private _usedPaymentRefs;

    event PolicyConfigured(
        address indexed agent,
        address indexed owner,
        uint128 perTxCap,
        uint128 dailyCap,
        bool active,
        bool enforceRecipientAllowlist,
        bool enforceIcmAllowlist
    );
    event RecipientAllowlistUpdated(address indexed agent, address indexed recipient, bool allowed);
    event DestinationChainAllowlistUpdated(
        address indexed agent,
        bytes32 indexed destinationBlockchainID,
        bool allowed
    );
    event SpendRecorded(
        address indexed agent,
        address indexed recipient,
        uint128 amount,
        bytes32 indexed paymentRef,
        uint128 newWindowSpent
    );
    event IcmDispatchRecorded(
        address indexed agent,
        bytes32 indexed destinationBlockchainID,
        address indexed destinationAddress,
        uint128 feeAmount,
        bytes32 paymentRef
    );

    error ZeroAddress();
    error ZeroAmount();
    error ZeroBlockchainID();
    error ZeroPaymentRef();
    error DuplicatePaymentRef(bytes32 paymentRef);
    error Unauthorized();
    error AgentInactive();
    error InvalidCaps();
    error ExceedsPerTxCap(uint128 amount, uint128 perTxCap);
    error ExceedsDailyCap(uint256 projected, uint128 dailyCap);
    error RecipientNotAllowed(address recipient);
    error DestinationChainNotAllowed(bytes32 destinationBlockchainID);
    error NonCustodialContract();

    modifier onlyPolicyOwner(address agent) {
        if (_policies[agent].owner != msg.sender) revert Unauthorized();
        _;
    }

    modifier onlyAgentOrOwner(address agent) {
        AgentPolicy storage policy = _policies[agent];
        if (msg.sender != agent && msg.sender != policy.owner) revert Unauthorized();
        _;
    }

    receive() external payable {
        revert NonCustodialContract();
    }

    fallback() external payable {
        revert NonCustodialContract();
    }

    /**
     * @notice Register or update a spend and ICM policy for an agent address.
     */
    function configurePolicy(
        address agent,
        uint128 perTxCap,
        uint128 dailyCap,
        bool active,
        bool enforceRecipientAllowlist,
        bool enforceIcmAllowlist
    ) external {
        if (agent == address(0)) revert ZeroAddress();
        if (perTxCap == 0 || dailyCap == 0 || perTxCap > dailyCap) revert InvalidCaps();

        AgentPolicy storage policy = _policies[agent];
        if (policy.owner != address(0) && policy.owner != msg.sender) {
            revert Unauthorized();
        }
        if (policy.owner == address(0)) {
            policy.owner = msg.sender;
            policy.windowStart = uint64(block.timestamp);
        }

        policy.perTxCap = perTxCap;
        policy.dailyCap = dailyCap;
        policy.active = active;
        policy.enforceRecipientAllowlist = enforceRecipientAllowlist;
        policy.enforceIcmAllowlist = enforceIcmAllowlist;

        emit PolicyConfigured(
            agent,
            policy.owner,
            perTxCap,
            dailyCap,
            active,
            enforceRecipientAllowlist,
            enforceIcmAllowlist
        );
    }

    function setAllowedRecipient(
        address agent,
        address recipient,
        bool allowed
    ) external onlyPolicyOwner(agent) {
        if (recipient == address(0)) revert ZeroAddress();
        _allowedRecipients[agent][recipient] = allowed;
        emit RecipientAllowlistUpdated(agent, recipient, allowed);
    }

    function setAllowedDestinationChain(
        address agent,
        bytes32 destinationBlockchainID,
        bool allowed
    ) external onlyPolicyOwner(agent) {
        if (destinationBlockchainID == bytes32(0)) revert ZeroBlockchainID();
        _allowedDestinationChains[agent][destinationBlockchainID] = allowed;
        emit DestinationChainAllowlistUpdated(agent, destinationBlockchainID, allowed);
    }

    function getPolicy(address agent) external view returns (AgentPolicy memory) {
        return _policies[agent];
    }

    function isRecipientAllowed(address agent, address recipient) external view returns (bool) {
        return _allowedRecipients[agent][recipient];
    }

    function isDestinationChainAllowed(
        address agent,
        bytes32 destinationBlockchainID
    ) external view returns (bool) {
        return _allowedDestinationChains[agent][destinationBlockchainID];
    }

    function isPaymentRefUsed(address agent, bytes32 paymentRef) external view returns (bool) {
        return _usedPaymentRefs[agent][paymentRef];
    }

    /**
     * @notice Pure view preflight check for an agent spend action.
     */
    function checkSpend(
        address agent,
        address recipient,
        uint128 amount,
        bytes32 paymentRef
    ) external view returns (bool ok, uint128 remainingDaily) {
        AgentPolicy storage policy = _policies[agent];
        if (!policy.active) return (false, 0);
        if (recipient == address(0) || amount == 0 || paymentRef == bytes32(0)) return (false, 0);
        if (_usedPaymentRefs[agent][paymentRef]) return (false, 0);
        if (policy.enforceRecipientAllowlist && !_allowedRecipients[agent][recipient]) {
            return (false, 0);
        }
        if (amount > policy.perTxCap) return (false, 0);

        uint128 currentSpent = _effectiveWindowSpent(policy);
        uint256 projected = uint256(currentSpent) + uint256(amount);
        if (projected > policy.dailyCap) return (false, 0);

        return (true, policy.dailyCap - uint128(projected));
    }

    /**
     * @notice Pure view preflight check for an Avalanche ICM / Teleporter route.
     */
    function checkIcmRoute(
        address agent,
        bytes32 destinationBlockchainID,
        address destinationAddress
    ) external view returns (bool) {
        AgentPolicy storage policy = _policies[agent];
        if (!policy.active) return false;
        if (destinationBlockchainID == bytes32(0) || destinationAddress == address(0)) {
            return false;
        }
        if (
            policy.enforceIcmAllowlist &&
            !_allowedDestinationChains[agent][destinationBlockchainID]
        ) {
            return false;
        }
        return true;
    }

    /**
     * @notice Enforce caps and record a unique spend reference in the 24h rolling window.
     */
    function recordSpend(
        address agent,
        address recipient,
        uint128 amount,
        bytes32 paymentRef
    ) external onlyAgentOrOwner(agent) {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (paymentRef == bytes32(0)) revert ZeroPaymentRef();

        AgentPolicy storage policy = _policies[agent];
        if (!policy.active) revert AgentInactive();
        if (_usedPaymentRefs[agent][paymentRef]) revert DuplicatePaymentRef(paymentRef);
        if (policy.enforceRecipientAllowlist && !_allowedRecipients[agent][recipient]) {
            revert RecipientNotAllowed(recipient);
        }
        if (amount > policy.perTxCap) revert ExceedsPerTxCap(amount, policy.perTxCap);

        uint128 newSpent = _consumeRollingWindow(policy, amount);
        _usedPaymentRefs[agent][paymentRef] = true;

        emit SpendRecorded(agent, recipient, amount, paymentRef, newSpent);
    }

    /**
     * @notice Enforce ICM destination allowlist and optional fee cap, recording the dispatch ref.
     */
    function recordIcmDispatch(
        address agent,
        bytes32 destinationBlockchainID,
        address destinationAddress,
        uint128 feeAmount,
        bytes32 paymentRef
    ) external onlyAgentOrOwner(agent) {
        if (destinationBlockchainID == bytes32(0)) revert ZeroBlockchainID();
        if (destinationAddress == address(0)) revert ZeroAddress();
        if (paymentRef == bytes32(0)) revert ZeroPaymentRef();

        AgentPolicy storage policy = _policies[agent];
        if (!policy.active) revert AgentInactive();
        if (_usedPaymentRefs[agent][paymentRef]) revert DuplicatePaymentRef(paymentRef);
        if (
            policy.enforceIcmAllowlist &&
            !_allowedDestinationChains[agent][destinationBlockchainID]
        ) {
            revert DestinationChainNotAllowed(destinationBlockchainID);
        }

        if (feeAmount > 0) {
            if (feeAmount > policy.perTxCap) revert ExceedsPerTxCap(feeAmount, policy.perTxCap);
            _consumeRollingWindow(policy, feeAmount);
        }

        _usedPaymentRefs[agent][paymentRef] = true;

        emit IcmDispatchRecorded(
            agent,
            destinationBlockchainID,
            destinationAddress,
            feeAmount,
            paymentRef
        );
    }

    function _effectiveWindowSpent(AgentPolicy storage policy) private view returns (uint128) {
        if (block.timestamp >= uint256(policy.windowStart) + WINDOW_DURATION) {
            return 0;
        }
        return policy.windowSpent;
    }

    function _consumeRollingWindow(
        AgentPolicy storage policy,
        uint128 amount
    ) private returns (uint128) {
        if (block.timestamp >= uint256(policy.windowStart) + WINDOW_DURATION) {
            policy.windowStart = uint64(block.timestamp);
            policy.windowSpent = 0;
        }
        uint256 projected = uint256(policy.windowSpent) + uint256(amount);
        if (projected > policy.dailyCap) {
            revert ExceedsDailyCap(projected, policy.dailyCap);
        }
        policy.windowSpent = uint128(projected);
        return policy.windowSpent;
    }
}
